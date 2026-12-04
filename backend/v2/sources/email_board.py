"""What the Email Communication board knows, and our written review of each row.

The board (audit findings, flow and campaign plans) is snapshotted in
v2/data/email_board.json. Items that name a Klaviyo flow or campaign attach
their findings to that row; the rest (other stores, drafts, account settings)
become rows of their own. Every row then gets a review: a verdict, what's
working, what's wrong and what to do next.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from v2.contract import row

STORES = ["TDO", "UK", "KOS", "WDO", "IA"]
KLAVIYO_STORE = "TDO"  # the Klaviyo account synced into this dashboard

_FILE = Path(__file__).resolve().parent.parent / "data" / "email_board.json"
_WORKSPACE = Path(__file__).resolve().parent.parent / "data" / "email_workspace.json"
_TYPE = {"flows": "Flow", "campaigns": "Campaign", "account": "Account"}
CLICK_TARGET = {"Campaign": 1.5, "Flow": 5.0, "Flow email": 5.0}


@lru_cache(maxsize=1)
def _items() -> tuple[dict[str, Any], ...]:
    try:
        return tuple(json.loads(_FILE.read_text())["items"])
    except (OSError, ValueError, KeyError):
        return ()


def _findings(item: dict[str, Any]) -> list[dict[str, Any]]:
    task = item.get("task") or {}
    return [
        {
            "key": f"board-{item['id']}-{i}",
            "label": f["label"],
            "severity": f.get("severity", "attention"),
            "message": f.get("why", ""),
            "source": "Email board",
            "fix": task.get("steps", []),
            "task_title": task.get("title"),
        }
        for i, f in enumerate(item.get("findings", []))
    ]


def _money(v: float) -> str:
    return f"${v:,.0f}" if v >= 100 else f"${v:,.2f}"


def _metric_review(fields: dict[str, Any], kind: str, total_revenue: float) -> dict[str, Any]:
    """Our opinion from the numbers alone."""
    delivered = fields.get("delivered") or 0
    revenue = fields.get("revenue") or 0
    click = fields.get("click_rate")
    bounce = fields.get("bounce_rate") or 0
    target = CLICK_TARGET.get(kind, 2.0)
    share = revenue / total_revenue * 100 if total_revenue else 0
    good: list[str] = []
    wrong: list[str] = []

    if delivered == 0 and revenue == 0:
        return {"verdict": "Not sending in this date range", "tone": "neutral", "good": [], "wrong": [],
                "next": "Nothing to judge. Check it's meant to be off."}
    if revenue:
        good.append(f"Brought {_money(revenue)} — {share:.0f}% of all email revenue in this range.")
    if click is not None and click >= target:
        good.append(f"Click rate {click:.1f}% beats the {target:g}% target.")
    if click is not None and delivered >= 100 and click < target:
        wrong.append(f"Only {click:.1f}% click (target {target:g}%).")
    if bounce > 2 and delivered >= 100:
        wrong.append(f"{bounce:.1f}% bounce — keep it under 2%.")
    if revenue == 0 and delivered >= 200:
        wrong.append(f"Delivered {delivered:,} times with no orders.")

    if wrong and revenue == 0:
        verdict, tone, nxt = "Not earning — fix or retire", "bad", "Fix the offer and links; if it still earns nothing, turn it off."
    elif share >= 15 and not wrong:
        verdict, tone, nxt = "Star — protect it", "good", "Don't change what works; test one new subject line at most."
    elif share >= 15:
        verdict, tone, nxt = "Big earner with a leak", "warn", "Fix the issue below; small gains here are worth the most money."
    elif wrong:
        verdict, tone, nxt = "Needs work", "warn", "Fix the issue below, then compare the next 2 weeks."
    else:
        verdict, tone, nxt = "Steady", "good", "Fine as is. Look at bigger earners first."
    return {"verdict": verdict, "tone": tone, "good": good, "wrong": wrong, "next": nxt}


def _merge_review(base: dict[str, Any], item: dict[str, Any]) -> dict[str, Any]:
    """The board's knowledge overrides the numbers where it says more."""
    review = dict(base)
    board = item.get("review") or {}
    problems = [f for f in item.get("findings", []) if f.get("severity") == "problem"]
    if board.get("verdict"):
        review["verdict"] = board["verdict"]
    elif problems:
        review["verdict"] = "Broken — fix first" if not base.get("good") else "Earning, but something is broken"
    review["tone"] = "bad" if problems else ("warn" if item.get("findings") else review.get("tone", "good"))
    review["wrong"] = [f["label"] + "." for f in item.get("findings", [])] + list(base.get("wrong", []))
    review["good"] = list(base.get("good", [])) + list(item.get("good", []))
    if board.get("next"):
        review["next"] = board["next"]
    elif item.get("task", {}).get("steps"):
        review["next"] = item["task"]["steps"][0] + "."
    return review


def enrich(rows: list[dict[str, Any]], unavailable: list[str]) -> list[dict[str, Any]]:
    """Add store, board findings and our review to Klaviyo rows, then add board-only rows."""
    top = [r for r in rows if not r["parent_id"]]
    total_revenue = sum(r["fields"].get("revenue") or 0 for r in top)
    used: set[str] = set()

    for r in rows:
        r["fields"]["store"] = r["fields"].get("store") or KLAVIYO_STORE
        kind = str(r["fields"].get("type") or "")
        review = _metric_review(r["fields"], kind, total_revenue)
        if not r["parent_id"]:
            title = r["title"].lower()
            for item in _items():
                if item.get("store") == KLAVIYO_STORE and any(m.lower() in title for m in item.get("match", [])):
                    used.add(item["id"])
                    r["findings"] = r.get("findings", []) + _findings(item)
                    review = _merge_review(review, item)
        r["review"] = review

    for item in _items():
        if item["id"] in used or item.get("match"):
            continue
        kind = _TYPE.get(item["group"], "Flow")
        fields = {"name": item["name"], "type": kind, "status": item.get("state", ""), "store": item["store"]}
        base = {"verdict": "", "tone": "neutral", "good": [], "wrong": [], "next": ""}
        review = _merge_review(base, item)
        if not review["verdict"]:
            review["verdict"] = "Healthy" if not item.get("findings") else "Needs work"
        rows.append(row(
            f"board:{item['id']}", fields, group=item["group"], subtitle=f"{item['store']} · {item.get('state', '')}".strip(" ·"),
            findings=_findings(item), review=review,
        ))
    return rows


def tasks_to_seed() -> list[dict[str, Any]]:
    """Board items with a task, for creating them in Task Management."""
    return [dict(item["task"], item_id=item["id"], store=item["store"], match=item.get("match"), name=item.get("name"))
            for item in _items() if item.get("task")]


def workspace(**_: Any) -> dict[str, Any]:
    """Goal, numbers, plan, audits and skills moved over from the Communication board."""
    try:
        data = json.loads(_WORKSPACE.read_text())
    except (OSError, ValueError):
        return {}
    data.pop("_about", None)
    return data
