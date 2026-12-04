"""SEO: what's wrong in Google, the bot's plan to fix it, and what it needs.

Today this page is built from the SEO Communication board (snapshot in
v2/data/seo_board.json + seo_workspace.json): the audit findings, the access
the bot still needs and the ideas waiting for a Yes. Each finding carries the
bot's plan ("how I'll do it") so a person can approve it in one click.

Live Search Console / PageSpeed / Shopify data is not on this computer yet.
With Sample numbers on, a "Top pages" group shows how the live page audit
will look (clicks, impressions, click rate, position, title length, speed);
those numbers are made up. See docs/rebuild/SEO_DATA.md for what to connect.
"""

from __future__ import annotations

import json
import zlib
from functools import lru_cache
from pathlib import Path
from typing import Any

from v2 import live
from v2.contract import Field, Source, row

PAGE = "seo"
_DATA = Path(__file__).resolve().parent.parent / "data"
STORES = ["TDO", "UK", "KOS", "WDO", "IA", "All"]
PRIORITY = {1: "High", 2: "Medium", 3: "Low"}

FIELDS = [
    Field("name", "What"),
    Field("area", "Area", "status"),
    Field("store", "Store", "status"),
    Field("priority", "Priority", "status"),
    Field("state", "State", "status"),
    Field("plan", "Plan move", description="The move on the SEO plan that fixes it."),
    Field("evidence", "Evidence"),
    Field("found", "Found", "date"),
    Field("clicks", "Clicks", "number", "sum", description="Google clicks, last 28 days (Search Console)."),
    Field("impressions", "Impressions", "number", "sum", description="Times shown in Google, last 28 days."),
    Field("ctr", "Click rate", "percent", description="Clicks ÷ impressions."),
    Field("position", "Position", "number", description="Average position in Google."),
    Field("title_len", "Title length", "number", description="Characters in the SEO title (Google shows ~60)."),
    Field("lcp", "Mobile LCP (s)", "number", description="Largest Contentful Paint on mobile, real users (CrUX). Good is under 2.5 s."),
    Field("indexed", "In Google", "status"),
    Field("open", "Open", "number", "sum", description="1 for an open finding."),
    Field("high", "High priority", "number", "sum", description="1 for an open high-priority finding."),
    Field("waiting", "Waiting for Yes", "number", "sum", description="1 for an idea or access waiting on a person."),
]
LIVE_ONLY = ["clicks", "impressions", "ctr", "position", "title_len", "lcp"]


@lru_cache(maxsize=1)
def _board() -> dict[str, Any]:
    try:
        return json.loads((_DATA / "seo_board.json").read_text())
    except (OSError, ValueError):
        return {"items": [], "areas": []}


def workspace(**_: Any) -> dict[str, Any]:
    try:
        data = json.loads((_DATA / "seo_workspace.json").read_text())
    except (OSError, ValueError):
        return {}
    data.pop("_about", None)
    return data


def _store(it: dict[str, Any]) -> str:
    t = it["title"]
    if "UK" in t.split() or t.startswith("UK "):
        return "UK"
    if it["store"] in ("The Dress Outlet", "TDO"):
        return "TDO"
    return it["store"] if it["store"] in STORES else "All" if it["store"] == "All" else it["store"]


def _finding(it: dict[str, Any]) -> list[dict[str, Any]]:
    kind, p = it["kind"], it.get("plan") or {}
    if kind == "issue":
        if it["status"] == "good":
            return []
        how = p.get("how") or [
            "Pull the affected pages from Search Console and list them here.",
            "Propose the fix for the top pages first and show the before numbers.",
            "Make the change after approval, then compare clicks after 4 weeks.",
        ]
        return [{"key": f"seo-{it['id']}", "label": it["title"], "severity": "problem" if it["priority"] == 1 else "attention",
                 "message": " ".join(x for x in [it["summary"], it["why"]] if x), "source": "SEO board",
                 "fix": how, "human": p.get("human") or "Approve the change before it goes live.",
                 "task_title": p.get("t") or f"Fix: {it['title']}"}]
    if kind == "access":
        if it["status"] == "have":
            return []
        return [{"key": f"seo-{it['id']}", "label": f"Bot needs {it['title']}" if it["status"] == "need" else f"Only part access to {it['title']}",
                 "severity": "problem" if it["status"] == "need" else "attention",
                 "message": " ".join(x for x in [it["summary"], f"Unlocks: {it['why']}" if it["why"] else ""] if x), "source": "SEO board",
                 "fix": ["Give the SEO bot read access (its own login, not a person's).",
                         "The bot runs a read-only test and reports what works.",
                         "Mark it as Have on this page."],
                 "human": f"{it['giver'] or 'Farzan'} gives the access." + (f" Cost: {it['cost']}." if it.get("cost") else ""),
                 "task_title": f"Access for the SEO bot: {it['title']}"}]
    if kind == "idea" and it["status"] == "proposed":
        return [{"key": f"seo-{it['id']}", "label": "Waiting for a Yes", "severity": "attention",
                 "message": " ".join(x for x in [it["summary"], it["why"]] if x), "source": "SEO board",
                 "fix": it.get("how") or ["Write up the change with before numbers.", "Make it after approval.", "Report the result after 4 weeks."],
                 "human": it.get("human") or "Farzan or Veneet approves.",
                 "task_title": it["title"]}]
    return []


def _state(it: dict[str, Any]) -> str:
    p = it.get("plan") or {}
    if it["kind"] == "access":
        return {"need": "Needs access", "partial": "Part access", "have": "Have"}.get(it["status"], it["status"])
    if it["kind"] == "idea":
        return "Approved" if it["status"] == "approved" else "Waiting for Yes"
    if it["status"] == "good":
        return "Working"
    return {"doing": "In progress", "done": "Fixed", "blocked": "Blocked"}.get(p.get("status", ""), "Open")


def _review(it: dict[str, Any], findings: list[dict[str, Any]]) -> dict[str, Any]:
    p = it.get("plan") or {}
    if not findings:
        return {"verdict": "Working" if it["status"] == "good" else "Nothing to do", "tone": "good", "good": [it["summary"]] if it["summary"] else [], "wrong": [], "next": ""}
    f = findings[0]
    return {"verdict": f["label"] if it["kind"] != "issue" else ("Fix first" if it["priority"] == 1 else "Fix soon"),
            "tone": "bad" if f["severity"] == "problem" else "warn",
            "good": [p["result"]] if p.get("result") else [],
            "wrong": [x for x in [it["summary"]] if x],
            "next": (f["fix"] or [""])[0]}


# ── Sample top pages (design only) ──────────────────────────────────────

_PAGES = ["prom-dresses", "formal-dresses", "cocktail-dresses", "mother-of-the-bride-dresses", "evening-gowns", "black-formal-dresses",
          "plus-size-formal-dresses", "quinceanera-dresses", "wedding-guest-dresses", "homecoming-dresses", "adrianna-papell",
          "champagne-dresses", "teal-dresses", "black-tie-dresses", "masquerade-dresses", "pant-suits", "long-sleeve-evening-dresses",
          "red-prom-dresses", "sequin-dresses", "bridesmaid-dresses"]


def _indexed(urls: list[str]) -> dict[str, str]:
    """Is each page in Google, from the daily URL Inspection sweep (Google allows ~2,000 live inspections a day)."""
    import sqlite3
    from pathlib import Path

    db = Path(__file__).resolve().parents[2] / "seo_console.db"
    out: dict[str, str] = {}
    try:
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
        for i in range(0, len(urls), 500):
            chunk = urls[i:i + 500]
            for u, v in conn.execute(f"SELECT url, verdict FROM inspections WHERE url IN ({','.join('?' * len(chunk))})", chunk):
                out[u] = "Yes" if v == "PASS" else "No"
        conn.close()
    except Exception:
        pass
    return out


def _page_findings(pg: dict[str, Any], indexed: str) -> list[dict[str, Any]]:
    out = []
    n = pg.get("title_len")
    if n and (n > 65 or n < 25):
        out.append({"key": "title-length", "label": "Title length", "severity": "attention",
                    "message": f"The page title is {n} characters; Google shows about 60.", "source": "Search Console",
                    "fix": ["Rewrite the SEO title to 50-60 characters with the main keyword first.", "Compare clicks 4 weeks after the change."]})
    if indexed == "No":
        out.append({"key": "not-indexed", "label": "Not in Google", "severity": "problem",
                    "message": "The last URL inspection says this page is not indexed.", "source": "Search Console",
                    "fix": ["Open the page in URL Inspection and read the reason.", "Fix it, then request indexing."]})
    if pg["impressions"] >= 1000 and pg["ctr"] < 1.0:
        out.append({"key": "low-ctr", "label": "Seen a lot, rarely clicked", "severity": "attention",
                    "message": f"{pg['impressions']:,} impressions but only {pg['ctr']}% clicked.", "source": "Search Console",
                    "fix": ["Rewrite the title and description to match what people searched.", "Check the position: under 10 is the first page."]})
    return out


def _sample_pages() -> list[dict[str, Any]]:
    out = []
    for i, slug in enumerate(_PAGES):
        h = zlib.crc32(slug.encode())
        imp = int(600_000 / (i + 1) ** 0.9) + h % 5000
        pos = round(2 + (h % 140) / 10, 1)
        ctr = round(max(0.3, 6 / pos - (h % 20) / 20), 2)
        title_len = 38 + h % 40
        lcp = round(1.8 + (h % 35) / 10, 1)
        out.append({"slug": slug, "impressions": imp, "clicks": int(imp * ctr / 100), "ctr": ctr, "position": pos,
                    "title_len": title_len, "lcp": lcp, "indexed": "Yes" if h % 9 else "No",
                    "store": "UK" if h % 7 == 0 else "TDO"})
    return out


def load(sample: bool = False, start: str | None = None, end: str | None = None, **_: Any) -> dict[str, Any]:
    b = _board()
    rows = []
    for it in b["items"]:
        group = {"issue": "issues", "access": "access", "idea": "ideas"}[it["kind"]]
        findings = _finding(it)
        p = it.get("plan") or {}
        rows.append(row(f"{it['kind']}:{it['id']}", {
            "name": it["title"], "area": it["area"], "store": _store(it), "priority": PRIORITY.get(it["priority"], "Low"),
            "state": _state(it), "plan": p.get("t", ""), "evidence": it.get("evidence", ""), "found": it.get("created") or None,
            "open": 1 if it["kind"] == "issue" and findings and p.get("status") != "done" else 0,
            "high": 1 if it["kind"] == "issue" and findings and it["priority"] == 1 and p.get("status") != "done" else 0,
            "waiting": 1 if it["kind"] in ("idea", "access") and findings else 0,
        }, group=group, title=it["title"], subtitle=it["area"], findings=findings, review=_review(it, findings)))

    if sample:
        for pg in _sample_pages():
            rows.append(row(f"page:{pg['slug']}", {
                "name": f"/collections/{pg['slug']}", "area": "Collection pages", "store": pg["store"], "priority": None, "state": None,
                "clicks": pg["clicks"], "impressions": pg["impressions"], "ctr": pg["ctr"], "position": pg["position"],
                "title_len": pg["title_len"], "lcp": pg["lcp"], "indexed": pg["indexed"],
            }, group="pages", title=f"/collections/{pg['slug']}", subtitle="Collection page"))

    live_pages, live_info = ([], {}) if sample else live.gsc_top_pages(start, end)
    if live_pages:
        idx = _indexed([x["url"] for x in live_pages])
        for pg in live_pages:
            path = pg["url"].split("//", 1)[-1].split("/", 1)[-1]
            rows.append(row(f"page:{pg['store']}:{pg['url']}", {
                "name": "/" + path, "area": "Top pages", "store": pg["store"], "priority": None, "state": None,
                "clicks": pg["clicks"], "impressions": pg["impressions"], "ctr": pg["ctr"], "position": pg["position"],
                "title_len": pg["title_len"], "lcp": pg.get("lcp"), "indexed": idx.get(pg["url"], ""),
            }, group="pages", title="/" + path, subtitle=f"{pg['store']} · Google Search Console, last 28 days",
                findings=_page_findings(pg, idx.get(pg["url"], ""))))

    ws = workspace()
    open_issues = [it for it in b["items"] if it["kind"] == "issue" and it["status"] != "good"]
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "groups": [
                {"key": "issues", "label": "What's wrong"},
                {"key": "pages", "label": "Top pages"},
                {"key": "access", "label": "Access the bot needs"},
                {"key": "ideas", "label": "Ideas to approve"},
            ] if sample or live_pages else [
                {"key": "issues", "label": "What's wrong"},
                {"key": "access", "label": "Access the bot needs"},
                {"key": "ideas", "label": "Ideas to approve"},
            ],
            "stores": STORES,
            "unavailable": [] if sample else ([] if live_info.get("speed_key") else ["lcp"]) if live_pages else LIVE_ONLY,
            "live": live_info,
            "supports_sample": True,
            "sample": sample,
            "sample_note": "Top pages and their clicks, click rate, position, title length and speed are made up to show how the live page audit will look. Board findings are real.",
            "no_range": True,
            "scorecard": [
                {"label": n["label"], "now": n["now"], "target": n["target"], "note": n.get("note", "")} for n in ws.get("numbers", [])
            ] + [
                {"label": "High-priority problems", "now": str(sum(1 for it in open_issues if it["priority"] == 1)), "target": "0", "note": "Open findings on the SEO board"},
            ],
            "last_synced_at": "2026-11-30",
        },
    }


SOURCE = Source(key=PAGE, section="seo", load=load, workspace=workspace)
