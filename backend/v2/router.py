"""/api/v2 — one router for every rebuilt page.

GET  /api/v2/pages/{page}                 rows + fields (+ each row's meta and previous-period numbers)
GET  /api/v2/pages/{page}/series?row=     daily series for one row (pop-up trend)
GET  /api/v2/pages/{page}/workspace       goal, numbers, plan, audits, skills
PUT  /api/v2/pages/{page}/workspace       save them (edit permission)
PUT  /api/v2/pages/{page}/rows/{row}/meta owner, pinned, dismiss / restore a finding
GET  /api/v2/pages/{page}/look            how the page looks: names, colours, column order
PATCH /api/v2/pages/{page}/rows/{row}     change a record's own fields (pages that allow it, e.g. Orders steps)
POST /api/v2/pages/{page}/rows            add records by hand or from a CSV (pages that allow it)
PUT  /api/v2/pages/{page}/look            save it for everyone (edit permission)

Comments, history and fix tasks for a row live in Task Management, linked by
the style "Audit: <page>:<row id>" (see frontend/src/v2/tasks).

Access uses the existing permission sections: a page is readable by anyone
who can open its section in the old dashboard, editable by anyone who can
edit that section.
"""

from __future__ import annotations

import json

from datetime import date, timedelta
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request

from auth import get_current_user, require_section
from database import get_db
from v2 import access, store
from v2.contract import Source
from v2.master_template import MasterLook
from v2.sources import SOURCES

router = APIRouter(prefix="/api/v2", tags=["v2"])


ACCESS_AS = {"template": "products"}


async def _source_for(page: str, user: dict, *, need_edit: bool = False) -> Source:
    source = SOURCES.get(page)
    if source is None:
        raise HTTPException(status_code=404, detail=f"Unknown page '{page}'")
    # New dashboards are shown page by page: admins see all, everyone else only what they were given (Access page).
    # The AI master template's sample page goes with Products, like the template itself.
    if page == "audit-template":
        # The audit template's sample page opens for anyone who may open SEO, Customer Service or Ads.
        if not any(access.may(user, s, need_edit) for s in ("seo", "customer-service", "ads")):
            access.log(user, "refused", page, "tried to change it" if need_edit else "tried to open it")
            raise HTTPException(status_code=403, detail="You don't have access to this page")
    elif not access.may(user, ACCESS_AS.get(page, page), need_edit):
        access.log(user, "refused", page, "tried to change it" if need_edit else "tried to open it")
        raise HTTPException(status_code=403, detail="You don't have access to this page")
    return source


def _require_admin(user: dict) -> None:
    if user.get("role") != "admin":
        access.log(user, "refused", "access", "tried to open Access")
        raise HTTPException(status_code=403, detail="Admins only")


# Page data is the same for everyone, so one read serves all users for a short while.
_page_cache: dict[tuple, tuple[float, dict[str, Any]]] = {}
_PAGE_TTL = 30.0


def _cached_load(source: Source, page: str, **kwargs: Any) -> dict[str, Any]:
    import time

    key = (page, tuple(sorted((k, str(v)) for k, v in kwargs.items() if k != "user")))
    hit = _page_cache.get(key)
    if hit and time.time() - hit[0] < _PAGE_TTL:
        return hit[1]
    data = source.load(**kwargs)
    if (data.get("meta") or {}).get("partial"):  # still being read (Board): don't keep an unfinished answer
        return data
    if len(_page_cache) > 300:
        _page_cache.clear()
    _page_cache[key] = (time.time(), data)
    return data


def _changed(page: str, user: dict, what: str, detail: str = "") -> None:
    """A write: forget the page's cached reads and note who did it."""
    for k in [k for k in _page_cache if k[0] == page]:
        _page_cache.pop(k, None)
    access.log(user, what, page, detail)


def _previous_range(start: str, end: str) -> tuple[str, str]:
    """The same number of days just before the range."""
    s, e = date.fromisoformat(start), date.fromisoformat(end)
    days = (e - s).days + 1
    return (s - timedelta(days=days)).isoformat(), (s - timedelta(days=1)).isoformat()


_SERVER_PARAMS = {"q": str, "store_key": str, "status": str, "group": str, "vendor": str, "sort": str, "desc": bool, "offset": int, "limit": int, "window": str, "focus": str, "vendors": str}


def _server_params(request: Request) -> dict[str, Any]:
    """Search / filter / sort / paging for sources that do it on the server (e.g. Products)."""
    out: dict[str, Any] = {}
    for key, kind in _SERVER_PARAMS.items():
        raw = request.query_params.get(key)
        if raw is None or raw == "":
            continue
        if kind is bool:
            out[key] = raw.lower() in ("1", "true", "yes")
        elif kind is int:
            out[key] = max(0, min(int(raw), 1000 if key == "limit" else 10_000_000))
        else:
            out[key] = raw[:2000]
    return out


@router.post("/pages/{page}/sync")
async def sync_page(page: str, start: str | None = None, end: str | None = None, user: dict = Depends(get_current_user)):
    """Sync now: pull fresh data from the page's live sources. Returns at once; poll GET .../sync for when it's done."""
    import threading

    from v2 import live

    source = await _source_for(page, user)
    if page not in live.PAGE_FEEDS:
        raise HTTPException(status_code=400, detail="This page has no live sources")
    live.invalidate(page)
    for k in [k for k in _page_cache if k[0] == page]:
        _page_cache.pop(k, None)

    def kick() -> None:
        try:
            source.load(start=start, end=end, sample=False, user=user)  # re-asks every feed, which refreshes the stale ones
        except Exception:
            pass
        finally:
            if page not in HISTORY_FEED:
                live._manual.discard(page)  # pages with stored history stay "syncing" until that run ends

    def kick_history() -> None:
        # Also refresh the page's stored history (locked: a run already going is not started twice).
        from v2 import history

        name = HISTORY_FEED.get(page)
        try:
            if name:
                history.run_sync(name, history.SOURCES[name], trigger="manual", by=str(user.get("name") or user.get("email") or user.get("id") or ""))
                if page == "sales" and (start or end):
                    from v2.sources import sales

                    sales.refresh(start, end)  # the chosen dates too, not only the default ones
        except Exception:
            pass
        finally:
            if page == "sales":
                from v2.sources import sales

                sales._cache.clear()
            for k in [k for k in _page_cache if k[0] == page]:
                _page_cache.pop(k, None)
            live._manual.discard(page)

    live._manual.add(page)
    threading.Thread(target=kick, daemon=True, name=f"sync-{page}").start()
    if page in HISTORY_FEED:
        threading.Thread(target=kick_history, daemon=True, name=f"sync-history-{page}").start()
    access.log(user, "sync", page, "asked for fresh data")
    return {"started": True}


# Pages whose stored history is refreshed by Sync now (and by the 2-hour job): page → source name in v2/history.py.
HISTORY_FEED = {"sales": "sales-history", "ads": "ads-history", "email-marketing": "klaviyo"}


@router.get("/pages/{page}/sync")
async def sync_status(page: str, user: dict = Depends(get_current_user)):
    from v2 import history, live

    await _source_for(page, user)
    name = HISTORY_FEED.get(page)
    runs = history.last_runs(name, 3) if name else []
    return {"syncing": live.syncing(page) or bool(runs and runs[0]["status"] == "running"),
            "history": {"source": name, "last_ok": history.last_ok(name) if name else None, "runs": runs}}



def _parse_filters(raw: str | None) -> dict[str, dict[str, Any]]:
    """Column filters from the table headers: a number range {"min": 1, "max": 9}, a
    date range {"from": "2026-01-01", "to": "2026-01-31"}, a tick-list {"any": ["Flow"]}
    or a search {"text": "bridal"}."""
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    out: dict[str, dict[str, Any]] = {}
    if isinstance(data, dict):
        for key, f in list(data.items())[:20]:
            if not isinstance(f, dict):
                continue
            clean: dict[str, Any] = {}
            if isinstance(f.get("text"), str) and f["text"].strip():
                clean["text"] = f["text"].strip().lower()[:200]
            for k in ("min", "max"):
                if isinstance(f.get(k), (int, float)) and not isinstance(f.get(k), bool):
                    clean[k] = f[k]
            # A date column filters on a from / to day, a set-answer column on a tick-list.
            for k in ("from", "to"):
                if isinstance(f.get(k), str) and f[k].strip():
                    clean[k] = f[k].strip()[:10]
            if isinstance(f.get("any"), list):
                picked = [str(x)[:200] for x in f["any"][:200] if isinstance(x, (str, int, float))]
                if picked:
                    clean["any"] = picked
            if clean:
                out[str(key)] = clean
    return out


def _passes(value: Any, f: dict[str, Any]) -> bool:
    if "any" in f:
        return str(value if value is not None else "") in f["any"]
    if "from" in f or "to" in f:
        on = str(value if value is not None else "")[:10]
        return bool(on) and (on >= f.get("from", "")) and (not f.get("to") or on <= f["to"])
    if "text" in f:
        return f["text"] in str(value if value is not None else "").lower()
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    return ("min" not in f or value >= f["min"]) and ("max" not in f or value <= f["max"])


def _apply_filters(data: dict[str, Any], filters: dict[str, dict[str, Any]], offset: int, limit: int | None) -> dict[str, Any]:
    """Keep the top rows whose columns pass every filter (with their nested rows), then page them."""
    rows = data.get("rows", [])
    children: dict[Any, list[dict[str, Any]]] = {}
    for r in rows:
        if r.get("parent_id") is not None:
            children.setdefault(r["parent_id"], []).append(r)

    def value(r: dict[str, Any], key: str) -> Any:
        return r.get("title") if key == "name" else (r.get("fields") or {}).get(key)

    top = [r for r in rows if r.get("parent_id") is None and all(_passes(value(r, k), f) for k, f in filters.items())]
    page = top[offset: offset + limit] if limit else top

    out: list[dict[str, Any]] = []
    def add(r: dict[str, Any]) -> None:
        out.append(r)
        for c in children.get(r["id"], []):
            add(c)
    for r in page:
        add(r)
    meta = {**data.get("meta", {}), "total": len(top), "offset": offset, "filtered": True}
    if limit:
        meta["limit"] = limit
    return {**data, "rows": out, "meta": meta}


@router.get("/pages/{page}")
async def get_page(
    page: str,
    request: Request,
    start: str | None = None,
    end: str | None = None,
    sample: bool = False,
    compare: bool = True,
    user: dict = Depends(get_current_user),
):
    source = await _source_for(page, user)
    params = _server_params(request)
    filters = _parse_filters(request.query_params.get("filters"))
    # sample=true fills missing numbers with made-up ones for design work; nothing is saved.
    if filters:
        # Column filters cover every row, not just the page shown: load them all, filter, then page.
        want_offset, want_limit = int(params.get("offset") or 0), params.get("limit")
        everything = _cached_load(source, page, start=start, end=end, sample=sample, user=user, **{**params, "offset": 0, "limit": 100000})
        server_paged = bool(everything.get("meta", {}).get("server"))
        data = _apply_filters(everything, filters, want_offset if server_paged else 0, (want_limit or 100) if server_paged else None)
    else:
        data = _cached_load(source, page, start=start, end=end, sample=sample, user=user, **params)

    # Previous period, so every number can say how it changed.
    meta = data.get("meta", {})
    if compare and meta.get("start") and meta.get("end"):
        p_start, p_end = _previous_range(meta["start"], meta["end"])
        previous = _cached_load(source, page, start=p_start, end=p_end, sample=sample, user=user)
        prev_fields = {r["id"]: r["fields"] for r in previous.get("rows", [])}
        numeric = {f["key"] for f in data.get("fields", []) if f["type"] in ("number", "percent", "currency")}
        for r in data["rows"]:
            pf = prev_fields.get(r["id"])
            if pf:
                r["prev"] = {k: pf.get(k) for k in numeric}
        meta["previous"] = {"start": p_start, "end": p_end}

    row_meta = store.all_meta(page)
    for r in data["rows"]:
        r["meta"] = row_meta.get(r["id"], {"owner": "", "pinned": False, "dismissed": {}})
    return data


@router.get("/pages/{page}/day-report")
async def get_day_report(page: str, on: str = "", user: dict = Depends(get_current_user)):
    """End of day for this page, written from the subtask and plan data."""
    from fastapi.concurrency import run_in_threadpool

    from v2 import task_plan

    await _source_for(page, user)

    def run() -> dict[str, Any]:
        from routes import task_management_routes as tm

        tasks = []
        prefix = f"audit: {page}:"
        with get_db() as conn:
            rows = conn.execute(
                "SELECT id, image_label, subtasks FROM designer_pipeline_items WHERE lower(style) LIKE ?", (prefix + "%",)
            ).fetchall()
        for r in rows:
            tasks.append({"id": r["id"], "title": r["image_label"], "steps": tm.ops_lib.parse_steps(json.loads(r["subtasks"] or "[]"))})
        return task_plan.day_report(page, tasks, on)

    return await run_in_threadpool(run)


@router.get("/pages/{page}/starter-tasks")
async def get_starter_tasks(page: str, user: dict = Depends(get_current_user)):
    """The dashboard team's tasks meant for this page, and which aren't on the task board yet."""
    from v2 import starter_tasks

    await _source_for(page, user)
    return starter_tasks.status(page)


@router.post("/pages/{page}/starter-tasks")
async def post_starter_tasks(page: str, body: dict = Body(...), user: dict = Depends(get_current_user)):
    """Bring this page's missing starter tasks into Task Management (once)."""
    from fastapi.concurrency import run_in_threadpool

    from v2 import starter_tasks

    await _source_for(page, user)
    key = str(body.get("connectionKey") or "")
    if not key:
        raise HTTPException(status_code=400, detail="connectionKey is required")
    out = await run_in_threadpool(starter_tasks.bring_in, page, key, str(body.get("board_list") or "TODO"), user)
    access.log(user, "starter-tasks", page, f"brought in {len(out['made'])} tasks")
    return out


@router.get("/pages/{page}/connections")
async def get_connections(page: str, user: dict = Depends(get_current_user)):
    """Where the page's numbers come from, whether each feed works, and the dashboard team's checks for it."""
    from datetime import datetime, timezone

    from fastapi.concurrency import run_in_threadpool

    from v2 import connections as conn

    source = await _source_for(page, user)

    def run() -> dict[str, Any]:
        data = _cached_load(source, page, start=None, end=None, sample=False, user=user)
        meta = data.get("meta") or {}
        rows = int(meta.get("total") or len([r for r in data.get("rows", []) if r.get("parent_id") is None]))
        try:
            cards = source.connections(meta=meta, rows=rows, user=user) if source.connections else conn.generic(page, meta, rows)
        except Exception as e:  # a broken check must not hide the page
            cards = [{"key": "page-data", "name": "Page data", "kind": "Database", "used_for": "Every number on this page",
                      "status": "error", "message": str(e)[:200], "last_success_at": None, "records": rows, "needs": [], "stores": []}]
        return {"connections": cards, "checks": conn.security_checks(page, cards),
                "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}

    return await run_in_threadpool(run)


@router.get("/pages/{page}/series")
async def get_series(
    page: str,
    row: str = Query(...),
    start: str | None = None,
    end: str | None = None,
    user: dict = Depends(get_current_user),
):
    source = await _source_for(page, user)
    if source.series is None:
        raise HTTPException(status_code=404, detail="This page has no trend data")
    return source.series(row, start=start, end=end, user=user)


@router.get("/pages/{page}/workspace")
async def get_workspace(page: str, user: dict = Depends(get_current_user)):
    source = await _source_for(page, user)
    seed = source.workspace(user=user) if source.workspace else None
    ws = store.get_workspace(page, seed)
    # A locked tab's content never leaves the server.
    locked = set(access.hidden_tabs(user, page))
    return {k: v for k, v in ws.items() if k not in locked} if locked & {"plan", "audits", "skills"} else ws


@router.put("/pages/{page}/workspace")
async def put_workspace(page: str, data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    await _source_for(page, user, need_edit=True)
    # Someone with a locked tab never received it, so their save must not wipe it.
    locked = set(access.hidden_tabs(user, page)) & {"plan", "audits", "skills"}
    if locked:
        kept = store.get_workspace(page, None)
        data = {**data, **{k: kept[k] for k in locked if k in kept}}
    _changed(page, user, "changed the page workspace")
    return store.save_workspace(page, data, by=user.get("name") or user.get("email") or "")


@router.put("/pages/{page}/rows/{row}/meta")
async def put_row_meta(page: str, row: str, change: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    await _source_for(page, user, need_edit=True)
    _changed(page, user, "changed a record", f"{row}: {', '.join(change.keys())}")
    return store.update_meta(page, row, change, user)


# V2 Master settings never write to the legacy Master Template preferences.
@router.get("/master-template/look")
async def get_master_look(user: dict = Depends(get_current_user)):
    return store.get_workspace("master-template-v2:look", None)


@router.put("/master-template/look")
async def put_master_look(data: MasterLook, user: dict = Depends(require_section("products", need_edit=True))):
    return store.save_workspace("master-template-v2:look", data.settings(), by=user.get("name") or user.get("email") or "")


# The page's look lives beside its workspace, under its own key.
@router.get("/pages/{page}/look")
async def get_look(page: str, user: dict = Depends(get_current_user)):
    await _source_for(page, user)
    return store.get_workspace(f"{page}:look", None)


@router.put("/pages/{page}/look")
async def put_look(page: str, data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    await _source_for(page, user, need_edit=True)
    _changed(page, user, "customized the page")
    return store.save_workspace(f"{page}:look", data, by=user.get("name") or user.get("email") or "")


# Pages that own their records (e.g. Orders) can change and add them.
@router.patch("/pages/{page}/rows/{row}")
async def patch_row(page: str, row: str, changes: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    source = await _source_for(page, user, need_edit=True)
    fn = source.extra.get("update")
    if fn is None:
        raise HTTPException(status_code=405, detail="This page's records can't be changed here")
    try:
        out = fn(row, changes, user=user)
        _changed(page, user, "changed a record", f"{row}: {', '.join(changes.keys())}")
        return out
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.post("/pages/{page}/rows")
async def post_rows(page: str, data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    source = await _source_for(page, user, need_edit=True)
    fn = source.extra.get("create")
    if fn is None:
        raise HTTPException(status_code=405, detail="Records can't be added on this page")
    try:
        out = fn(data, user=user)
        if not (data.get("csv_b64") and not data.get("commit")):
            _changed(page, user, "added records", "statement import" if data.get("csv_b64") else str(data.get("name") or "")[:80])
        return out
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


# Extra detail for one record, loaded when its pop-up opens (e.g. Wholesale analytics + work log).
@router.get("/pages/{page}/rows/{row}/detail")
async def get_row_detail(page: str, row: str, user: dict = Depends(get_current_user)):
    source = await _source_for(page, user)
    fn = source.extra.get("detail")
    if fn is None:
        raise HTTPException(status_code=404, detail="No detail for this page")
    try:
        return fn(row, user=user)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


# Work done: what people and bots reported on this page's tasks (Report tab),
# summed by person and day, for the "Work done" view beside Board / List / Sheet.
@router.get("/pages/{page}/work-done")
async def get_work_done(page: str, days: int = 14, user: dict = Depends(get_current_user)):
    await _source_for(page, user)
    days = max(1, min(int(days), 90))
    since = (date.today() - timedelta(days=days - 1)).isoformat()
    style = "%" if page == "tasks" else f"audit: {page.lower()}:%"
    with get_db() as conn:
        try:
            rows = conn.execute(
                """SELECT r.id, r.item_id, r.report_date, r.work_done, r.quantity, r.proof_url, r.blockers, r.actor_name,
                          i.image_label AS task, i.style
                   FROM task_management_work_reports r JOIN designer_pipeline_items i ON i.id = r.item_id
                   WHERE r.report_date >= ? AND LOWER(COALESCE(i.style,'')) LIKE ?
                   ORDER BY r.report_date DESC, r.id DESC LIMIT 1000""",
                (since, style),
            ).fetchall()
        except Exception:  # table not made yet on a fresh install
            rows = []
    # Plus the Work tab entries logged on the page's records.
    logged = store.work_between(page, since)
    people: dict[str, dict[str, Any]] = {}
    combined = [dict(r) for r in rows] + [
        {"id": -w["id"], "item_id": 0, "report_date": w["occurred_on"], "work_done": w["what"] + (f" · {w['outcome']}" if w["outcome"] else ""),
         "quantity": w["qty"], "proof_url": None, "blockers": None, "actor_name": w["who"],
         "task": w["row_title"] or w["row_id"], "style": f"{w['page_key']}:{w['row_id']}"}
        for w in logged
    ]
    combined.sort(key=lambda r: (r["report_date"], r["id"]), reverse=True)
    for r in combined:
        p = people.setdefault(r["actor_name"] or "Someone", {"name": r["actor_name"] or "Someone", "total": 0, "reports": 0, "by_day": {}})
        q = int(r["quantity"] or 0) or 1
        p["total"] += q
        p["reports"] += 1
        p["by_day"][r["report_date"]] = p["by_day"].get(r["report_date"], 0) + q
    return {
        "since": since,
        "days": [(date.today() - timedelta(days=i)).isoformat() for i in range(days - 1, -1, -1)],
        "people": sorted(people.values(), key=lambda x: -x["total"]),
        "reports": combined[:200],
    }



# The Work tab on every pop-up: what was done on this record, by whom, how, and how many.
@router.get("/pages/{page}/rows/{row}/work")
async def get_work(page: str, row: str, user: dict = Depends(get_current_user)):
    await _source_for(page, user)
    return {"work": store.list_work(page, row)}


@router.post("/pages/{page}/rows/{row}/work")
async def post_work(page: str, row: str, data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    await _source_for(page, user)
    try:
        access.log(user, "logged work", page, row)
        return store.add_work(page, row, data, user)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.delete("/pages/{page}/work/{work_id}")
async def delete_work(page: str, work_id: int, user: dict = Depends(get_current_user)):
    await _source_for(page, user)
    try:
        store.delete_work(page, work_id, user)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"ok": True}



# ── Access: who sees which dashboard and tab, invites, safety checks ─────


@router.get("/me")
async def get_me(user: dict = Depends(get_current_user)):
    """What this person may open. Admins get everything."""
    admin = user.get("role") == "admin"
    return {"id": user["id"], "name": user.get("name") or "", "role": user.get("role") or "employee", "admin": admin,
            "pages": {} if admin else access.grants_for(int(user["id"])), "blocked": access.blocked_pages(user)}


@router.get("/access")
async def get_access(user: dict = Depends(get_current_user)):
    _require_admin(user)
    users = access.people()
    return {"users": users, "settings": access.settings(), "checks": access.checks(users), "activity": access.recent(80)}


@router.put("/access/users/{user_id}")
async def put_access(user_id: int, data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    _require_admin(user)
    grants = data.get("grants") or {}
    access.set_grants(user_id, grants, user)
    access.log(user, "changed access", detail=f"user {user_id}: " + ", ".join(f"{k}={(g or {}).get('level') or 'none'}" for k, g in grants.items())[:250])
    return {"ok": True}


@router.post("/access/users/{user_id}/active")
async def post_active(user_id: int, data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    _require_admin(user)
    access.set_active(user_id, bool(data.get("active")), user)
    return {"ok": True}


@router.post("/access/invite")
async def post_invite(data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    _require_admin(user)
    name, email = str(data.get("name") or "").strip(), str(data.get("email") or "").strip().lower()
    if not name or "@" not in email:
        raise HTTPException(status_code=400, detail="Give a name and an email")
    return access.invite(name, email, data.get("grants") or {}, user)


@router.put("/access/settings")
async def put_access_settings(data: dict[str, Any] = Body(...), user: dict = Depends(get_current_user)):
    _require_admin(user)
    return access.save_settings(data, user)
