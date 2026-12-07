"""Board (/v2/board): every dashboard in one list, so nothing is skipped.

One row per dashboard: what Farzan asked for, who has it, and what data the
page really holds right now. The data state is read from each page's own
source, never typed in. To-dos are Task Management tasks with the style
"Audit: board:<row id>", so they are counted and opened on the frontend.
"""

from __future__ import annotations

import re
import time
from concurrent.futures import Future, ThreadPoolExecutor, wait
from typing import Any

from database import get_db
from v2 import store
from v2.contract import Field, Source, row

PAGE = "board"
KEY = "board-dashboards"

FARZAN = "Farzan's list"
ALSO = "Also asked"
OTHER = "Other dashboards"

# Pages that show other pages' work and hold no records of their own.
_NO_DATA = {"company", "tasks", "access"}
# Pages on their own API: count their lines in this table instead.
_TABLES = {"pick-desk": "pick_lines"}

_EDITABLE = {"asked", "owner", "note", "blocked", "done", "issue"}

STATES = {
    "live": "Real data",
    "warning": "Data needs attention",
    "sample": "Sample numbers only",
    "empty": "No data here",
    "tool": "No data of its own",
    "not_built": "Not built",
    "blocked": "Blocked",
    "reading": "Reading…",
    "error": "No data: can't read it",
}


def _d(id_: str, title: str, group: str, page: str = "", asked: str = "", owner: str = "", blocked: str = "") -> dict[str, Any]:
    return {"id": id_, "title": title, "group": group, "page": page, "asked": asked, "owner": owner, "note": "", "blocked": blocked, "done": "", "issue": ""}


def _seed() -> dict[str, Any]:
    """Farzan's sheet "TDO - SEO Master Dashboard" and his Loom of 3 Dec 2026."""
    return {
        "dashboards": [
            _d("seo", "SEO", FARZAN, "seo", "Every audit on the page, with real numbers."),
            _d("ads", "Ads", FARZAN, "ads", "All live campaigns."),
            _d("social", "Social", FARZAN, "", "On the sheet with nothing written beside it."),
            _d("email", "Email", FARZAN, "email-marketing", "All live campaigns from every store. No store or campaign left out."),
            _d("dev", "Dev", FARZAN, "dev", "All developer audits."),
            _d("product", "Product", FARZAN, "products", "All of it."),
            _d("cs", "Customer Service", FARZAN, "customer-service", "All numbers, Freshdesk for one, plus what is on Frank's sheet. Say which numbers came in."),
            _d("listings", "Listings", FARZAN, "", "All numbers from Frank's sheet and videos. Say which numbers came in."),
            _d("orders", "Orders / Shipping", FARZAN, "orders", "All numbers. Say which numbers came in."),
            _d("content", "Content", FARZAN, "content", "On the sheet with nothing written beside it."),
            _d("owner-dashboard", "Owner dashboard and access", ALSO, "access", "One dashboard only Farzan sees, for bookkeeping. Close a whole dashboard or single tabs for employees.", "Abhishek"),
            _d("ai-template", "Master AI template", ALSO, "", "The AI makes its own master template.", blocked="Waiting for Farzan's handoff video."),
            _d("company", "Company", OTHER, "company"),
            _d("tasks", "Tasks", OTHER, "tasks"),
            _d("sales", "Sales", OTHER, "sales"),
            _d("wholesale", "Wholesale", OTHER, "wholesale"),
            _d("factory-orders", "Factory Orders", OTHER, "factory-orders"),
            _d("buying", "Buying", OTHER, "buying"),
            _d("bookkeeping", "Bookkeeping", OTHER, "bookkeeping"),
            _d("pick-desk", "Pick Desk", OTHER, "pick-desk"),
        ]
    }


# Lines saved before their page existed still have no page; point them at it.
_BUILT_SINCE = {"ads": "ads", "dev": "dev", "content": "content"}


def _data() -> dict[str, Any]:
    data = store.get_workspace(KEY, _seed())
    for d in data.get("dashboards", []):
        if not d.get("page") and d["id"] in _BUILT_SINCE:
            d["page"] = _BUILT_SINCE[d["id"]]
    return data


def _save(data: dict[str, Any], user: dict | None) -> None:
    store.save_workspace(KEY, data, by=(user or {}).get("name") or (user or {}).get("email") or "")


def _table_count(table: str) -> int:
    with get_db() as conn:
        return int(conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0])  # table name comes from _TABLES only


def _state(d: dict[str, Any], user: dict | None) -> tuple[str, int | None, str]:
    """(state, records, why) for one dashboard, read from the page itself."""
    if d.get("blocked"):
        return "blocked", None, d["blocked"]
    page = d.get("page") or ""
    if not page:
        return "not_built", None, "There is no page for it yet."
    if page in _NO_DATA:
        return "tool", None, "It shows work from the other pages."
    hit = _seen.get(page)
    return hit[1] if hit else ("reading", None, "Still reading this page. Refresh in a moment.")


def _remember(page: str, user: dict | None) -> None:
    try:
        _seen[page] = (time.monotonic(), _read(page, user))
    finally:
        _reading.pop(page, None)


# Reading every page takes seconds, and editing a line on the board changes none of them.
_seen: dict[str, tuple[float, tuple[str, int | None, str]]] = {}
_SEEN_TTL = 60.0
_reading: dict[str, Future] = {}
_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="board")
_WAIT = 4.0


def _read(page: str, user: dict | None) -> tuple[str, int | None, str]:
    try:
        if page in _TABLES:
            n = _table_count(_TABLES[page])
            return ("live" if n else "empty"), n, "" if n else "Its tables have no lines on this computer."
        from v2.sources import SOURCES  # here, not at the top: sources/__init__ imports this module

        source = SOURCES.get(page)
        if source is None:
            return "not_built", None, "There is no page for it yet."
        out = source.load(start=None, end=None, sample=False, user=user)
    except Exception:  # Exceptions from HTTP clients can contain credentials in URLs.
        return "error", None, "The source could not be read. Check its connection and server logs."
    meta = out.get("meta") or {}
    n = int(meta["total"] if meta.get("total") is not None else len(out.get("rows") or []))
    sample_note = str(meta.get("sample_note") or "")
    # A page with a sample switch always carries the note; only "sample" says the switch is on.
    is_sample = bool(meta.get("sample")) if meta.get("supports_sample") else meta.get("is_sample", bool(sample_note))
    if is_sample:
        return "sample", n, sample_note or "Some of its numbers are made up."
    live = meta.get("live") if isinstance(meta.get("live"), dict) else {}
    if meta.get("data_error") or live.get("error") or live.get("failed"):
        return ("warning" if n else "error"), n, "A data feed failed. Available records may be cached or incomplete; check Connections."
    if meta.get("data_warning") or meta.get("notice"):
        return ("warning" if n else "empty"), n, "The source reports a data warning. Open the page to review it."
    if not n:
        return "empty", 0, "The page has no records on this computer."
    return "live", n, ""


# Which template each page is built on, so the list says it in one word.
TEMPLATES = {
    "sales": "AI master template", "products": "AI master template", "wholesale": "AI master template",
    "content": "AI master template", "bookkeeping": "AI master template", "orders": "AI master template",
    "customer-service": "AI audit template", "seo": "AI audit template", "email-marketing": "AI master template",
    "ads": "AI audit template", "dev": "AI audit template",
    "tasks": "Task template",
    "company": "Own screen", "board": "Own screen", "buying": "Own screen",
    "factory-orders": "Own screen", "pick-desk": "Own screen", "access": "Own screen",
}

FIELDS = [
    Field("done", "Done", "status", description="Ticked when this dashboard is finished. Done ones drop to the bottom; nothing is deleted."),
    Field("state", "Data", "status", description="What the page holds right now, read from the page itself."),
    Field("issue", "What's wrong", description="Anything the data can't tell us: write it here and the dashboard shows as needing work."),
    Field("template", "Template", "status", description="Which template the page is built on."),
    Field("records", "Records", "number", description="How many records the page has."),
    Field("owner", "Who has it"),
    Field("asked", "What was asked for"),
    Field("note", "Notes"),
]

# What's wrong with a dashboard, by the state its own page reports.
_WRONG = {
    "warning": ("attention", "Check data feeds", "", ["Open the page and review its data warning", "Check the failing or incomplete connection", "Refresh and verify the records"]),
    "not_built": ("problem", "Not built yet", "There is no page for it yet.", ["Decide which template it uses", "Build the page from that template", "Connect its data"]),
    "blocked": ("problem", "Blocked", "", ["Clear what is blocking it"]),
    "error": ("problem", "Can't read its data", "", ["Open the page and read the error", "Fix the source", "Check the page again"]),
    "empty": ("problem", "No records here", "", ["Check the connection", "Run its sync", "Confirm records show"]),
    "sample": ("attention", "Still on sample numbers", "", ["Connect the real source", "Turn off Sample numbers", "Check the numbers against the source"]),
}


def _dash_findings(d: dict[str, Any], state: str, why: str) -> list[dict[str, Any]]:
    if d.get("done"):
        return []
    out = []
    # What the data can't tell us: someone wrote down what is wrong with this dashboard.
    if d.get("issue"):
        out.append({"key": "dash-issue", "label": "Needs work", "severity": "attention", "source": "Dashboards",
                    "message": d["issue"], "task_title": f"{d['title']}: {d['issue'][:60]}",
                    "fix": ["Look at what was written here", "Fix it on the page", "Clear this note"], "human": ""})
    hit = _WRONG.get(state)
    if not hit:
        return out
    sev, label, default_why, fix = hit
    return out + [{
        "key": f"dash-{state}", "label": label, "severity": sev, "source": "Dashboards",
        "message": why or d.get("blocked") or default_why or f"{d['title']} is not on real data yet.",
        "task_title": f"{label}: {d['title']}", "fix": fix, "human": "",
    }]


def load(user: dict | None = None, **_: Any) -> dict[str, Any]:
    items = _data().get("dashboards", [])
    # Read the pages side by side and never wait long: a page that reads a live
    # store (Sales) can take half a minute, and it fills in on the next refresh.
    stale = [p for p in {d["page"] for d in items if d.get("page") and not d.get("blocked") and d["page"] not in _NO_DATA}
             if not ((hit := _seen.get(p)) and time.monotonic() - hit[0] < _SEEN_TTL) and p not in _reading]
    for p in stale:
        _reading[p] = _pool.submit(_remember, p, user)
    wait(list(_reading.values()), timeout=_WAIT)
    rows = []
    counts = {k: 0 for k in STATES}
    for d in items:
        state, records, why = _state(d, user)
        counts[state] += 1
        page = d.get("page", "")
        findings = _dash_findings(d, state, why)
        rows.append(row(d["id"], {
            "state": state, "state_label": STATES[state], "why": why, "records": records,
            "template": TEMPLATES.get(page, "Not built") if page else "Not built",
            "asked": d.get("asked", ""), "owner": d.get("owner", ""), "note": d.get("note", ""),
            "blocked": d.get("blocked", ""), "page": page, "added": 1 if d.get("added") else 0,
            "done": "Done" if d.get("done") else "", "issue": d.get("issue", ""),
        }, group=d.get("group") or OTHER, title=d["title"], subtitle=f"/v2/{page}" if page else "No page yet", findings=findings))
    # Done ones stay on the list, at the bottom.
    rows.sort(key=lambda r: 1 if r["fields"].get("done") else 0)
    needs_work = sum(1 for r in rows if r.get("findings") and not r["fields"].get("done"))
    health = {"problem": 0, "attention": 0, "good": 0, "idle": 0}
    for r in rows:
        worst = max((f["severity"] for f in r.get("findings") or []), key=lambda x: {"attention": 1, "problem": 2}.get(x, 0), default="")
        neutral = r["fields"]["state"] in {"reading", "tool"} or r["fields"]["done"]
        health[worst or ("idle" if neutral else "good")] += 1
    return {"fields": [f.to_dict() for f in FIELDS], "rows": rows, "meta": {
        "no_range": True, "counts": counts, "health_counts": health, "total": len(rows), "partial": counts["reading"] > 0,
        "groups": [{"key": FARZAN, "label": FARZAN}, {"key": ALSO, "label": ALSO}, {"key": OTHER, "label": OTHER}],
        "totals": {"dashboards": len(rows), "live": counts["live"], "needs_work": needs_work,
                   "not_built": counts["not_built"], "records": sum(r["fields"]["records"] or 0 for r in rows)},
    }}


def update(row_id: str, changes: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    data = _data()
    items = data.get("dashboards", [])
    d = next((x for x in items if x["id"] == row_id), None)
    if d is None:
        raise ValueError("Unknown dashboard")
    if changes.get("removed"):
        if not d.get("added"):
            raise ValueError("Only a line someone added can be removed")
        data["dashboards"] = [x for x in items if x["id"] != row_id]
    else:
        for k, v in changes.items():
            if k in _EDITABLE:
                d[k] = str(v or "").strip()[:500]
    _save(data, user)
    return {"ok": True}


def create(data_in: dict[str, Any], user: dict | None = None) -> dict[str, Any]:
    title = str(data_in.get("title") or "").strip()[:80]
    if not title:
        raise ValueError("Give it a name")
    data = _data()
    items = data.setdefault("dashboards", [])
    base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "line"
    new_id, n = base, 2
    while any(x["id"] == new_id for x in items):
        new_id, n = f"{base}-{n}", n + 1
    items.append({**_d(new_id, title, ALSO, "", str(data_in.get("asked") or "").strip()[:500], str(data_in.get("owner") or "").strip()[:80]), "added": True})
    _save(data, user)
    return {"ok": True, "id": new_id}


SOURCE = Source(key=PAGE, section="task_management", load=load, extra={"update": update, "create": create})


def _self_check() -> None:
    seed = _seed()["dashboards"]
    assert len({d["id"] for d in seed}) == len(seed), "ids must be unique"
    assert _state({"blocked": "x"}, None)[0] == "blocked"
    assert _state({"page": ""}, None)[0] == "not_built"
    assert _state({"page": "tasks"}, None)[0] == "tool"
    assert _state({"page": "never-read"}, None)[0] == "reading"
    assert all(d["page"] for d in _data()["dashboards"] if d["id"] in _BUILT_SINCE)
    print("ok")


if __name__ == "__main__":
    _self_check()
