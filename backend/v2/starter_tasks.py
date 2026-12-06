"""Starter tasks: the dashboard team's tasks, each brought into the one page where it's worked.

The list is v2/data/dashboard_team_tasks.json. Each task becomes a Task Management
task with the style "Audit: <page>:dash-<id>" (so it shows in that page's Tasks
and opens in its pop-up), its steps as subtasks. Bringing them in twice adds nothing.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

from database import get_db

_FILE = Path(__file__).resolve().parent / "data" / "dashboard_team_tasks.json"


def style_for(page: str, row: str = "") -> str:
    """A task about one record hangs off that record, so it opens in that record's
    pop-up; a task about the page itself hangs off the page."""
    return f"Audit: {page}:{row or 'page'}"


def for_page(page: str) -> list[dict[str, Any]]:
    try:
        items = json.loads(_FILE.read_text())["tasks"]
    except (OSError, ValueError, KeyError):
        return []
    return [t for t in items if t.get("page") == page]


def style_of(page: str, task: dict[str, Any]) -> str:
    return style_for(page, task.get("row", ""))


def _made(page: str) -> set[tuple[str, str]]:
    """(style, title) of the starter tasks already on the board, so none is made twice."""
    try:
        with get_db() as conn:
            rows = conn.execute("SELECT style, image_label FROM designer_pipeline_items WHERE lower(style) LIKE ?", (f"audit: {page}:%".lower(),)).fetchall()
        return {(str(r["style"]).lower(), str(r["image_label"] or "").strip().lower()) for r in rows}
    except Exception:
        return set()


def _titles(page: str) -> set[str]:
    return {title for _style, title in _made(page)}


def existing_styles(page: str) -> set[str]:
    return {style for style, _title in _made(page)}


def status(page: str) -> dict[str, Any]:
    items = for_page(page)
    have = _titles(page)
    missing = [t for t in items if t["title"].strip().lower() not in have]
    # Tasks already on the board whose subtasks are still missing "how it will be done".
    thin = 0
    for t in items:
        if t["title"].strip().lower() in have and _needs_filling(page, t):
            thin += 1
    return {"total": len(items), "needs_filling": thin,
            "missing": [{"id": t["id"], "title": t["title"], "priority": t["priority"], "area": t.get("area", ""), "row": t.get("row", "")} for t in missing]}


def _stored_steps(page: str, title: str) -> tuple[int, list[dict[str, Any]]]:
    """The task on this page with this title (any of its styles), and its subtasks."""
    try:
        with get_db() as conn:
            row = conn.execute(
                "SELECT id, subtasks FROM designer_pipeline_items WHERE lower(style) LIKE ? AND lower(trim(image_label)) = ? ORDER BY id LIMIT 1",
                (f"audit: {page}:%".lower(), title.strip().lower()),
            ).fetchone()
        if not row:
            return 0, []
        return int(row["id"]), json.loads(row["subtasks"] or "[]")
    except Exception:
        return 0, []


def _needs_filling(page: str, task: dict[str, Any]) -> bool:
    wanted = {str(s.get("title") or "").strip().lower() for s in task.get("steps") or [] if isinstance(s, dict)}
    if not wanted:
        return False
    _id, steps = _stored_steps(page, task["title"])
    by_title = {str(s.get("title") or "").strip().lower(): s for s in task.get("steps") or [] if isinstance(s, dict)}
    for s in steps:
        want = by_title.get(str(s.get("text") or "").strip().lower())
        if not want:
            continue
        current = str(s.get("how") or "").strip()
        if not current and str(want.get("how") or "").strip():
            return True
        if not s.get("subtasks") and str(s.get("how") or "").strip() and (s.get("how_from") == "starter" or _was_ours(s, want)):
            return True
        # Wording this list wrote before, now improved.
        if (s.get("how_from") == "starter" or _was_ours(s, want)) and str(want.get("how") or "").strip() != current:
            return True
    return False


def _was_ours(step: dict[str, Any], want: dict[str, Any]) -> bool:
    """True when this list wrote the step's wording: its "what" is still there word
    for word. Rows filled before the marker existed are caught this way."""
    what = str(want.get("what") or "").strip()
    return bool(what) and str(step.get("why") or "").strip() == what


def _steps(texts: list, why: str = "", approver: str = "Farzan") -> str:
    """Each subtask carries why it is needed and who signs it off, so the whole
    plan lives in the subtask the person opens."""
    out = []
    for t in texts:
        step = t if isinstance(t, dict) else {"title": str(t)}
        out.append({
            "id": f"s{uuid.uuid4().hex[:10]}",
            "text": str(step.get("title") or step.get("text") or "")[:500],
            "done": False, "status": "Open",
            "doer": step.get("doer") or "human",
            # What this step is, in its own words; the task's why only if the step has none.
            "why": str(step.get("what") or step.get("why") or why)[:2000],
            # How it will be done: the bot's method, read before anyone approves.
            "how": str(step.get("how") or "")[:2000],
            "why_from": "starter", "how_from": "starter",
            "subtasks": _plan_substeps(str(step.get("how") or "")),
            "planned_minutes": step.get("minutes"),
            "approver": approver,
            "signoffs": [{"who": approver, "decision": "waiting", "comment": "", "at": ""}] if approver else [],
        })
    return json.dumps(out, ensure_ascii=False)


def _plan_substeps(how: str) -> list[dict[str, Any]]:
    """Each line of "how it will be done" is a real sub-step from the start: what the
    bot does, the access it still needs, and where a person has to say yes."""
    out = []
    for line in (how or "").split("\n"):
        line = line.strip()
        if not line:
            continue
        doer = "bot" if line.startswith("🤖") else "approval" if line.startswith(("🔑", "🙋")) else "human"
        out.append({"id": f"s{uuid.uuid4().hex[:10]}", "text": line[:500], "done": False, "status": "Open", "doer": doer})
    return out


def bring_in(page: str, connection_key: str, board_list: str, user: dict) -> dict[str, Any]:
    """Create the page's missing starter tasks. A computer with no Google Sheet keeps them in its own database."""
    from fastapi import HTTPException

    from routes import designer_pipeline as pipeline

    have = _titles(page)
    made, failed, filled = [], [], []
    for t in for_page(page):
        style = style_of(page, t)
        if t["title"].strip().lower() in have:
            # Already on the board: top up each subtask's wording without touching anyone's work.
            try:
                if _top_up(page, t, user):
                    filled.append(t["id"])
            except Exception:
                pass
            continue
        where = f"About the {t['row']} dashboard" if t.get("row") else t.get("area") or "The dashboards in general"
        note = f"For the dashboard team · {where}.\nWhy: {t['why']}"
        req = pipeline.CreateItemRequest(connectionKey=connection_key, label=t["title"], style=style, priority=t["priority"], note=note, board_list=board_list, status="Not Started")
        try:
            try:
                res = pipeline.create_task_item(req, user)
            except HTTPException as exc:
                if exc.status_code == 503 and "not connected" in str(exc.detail).lower():
                    res = pipeline.create_task_item(req, user, sync_sheet=False)  # no sheet on this computer
                else:
                    raise
            item_id = int(res["id"] if isinstance(res, dict) else getattr(res, "id"))
            if t.get("steps"):
                pipeline.update_item_meta(item_id, pipeline.UpdateItemMetaRequest(subtasks=_steps(t["steps"], t.get("why", ""))), user)
            made.append(t["id"])
        except Exception as exc:  # one bad task must not stop the rest
            failed.append({"id": t["id"], "error": str(getattr(exc, "detail", exc))[:200]})
    return {"made": made, "filled": filled, "failed": failed}


def _top_up(page: str, task: dict[str, Any], user: dict) -> bool:
    """A starter task already on the board keeps its status, signoffs and reports;
    only the wording the team reads (what it is, how it will be done, the time)
    is filled in, and only where the subtask has none."""
    from routes import designer_pipeline as pipeline

    wanted = {}
    for raw in task.get("steps") or []:
        if isinstance(raw, dict):
            wanted[str(raw.get("title") or "").strip().lower()] = raw
    if not wanted:
        return False
    item_id, steps = _stored_steps(page, task["title"])
    if not item_id or not steps:
        return False
    changed = False
    for step in steps:
        want = wanted.get(str(step.get("text") or "").strip().lower())
        if not want:
            continue
        # The old rows all carried the task's own why, repeated; that counts as empty.
        repeated = str(task.get("why") or "").strip()
        for key, source in (("why", "what"), ("how", "how")):
            value = str(want.get(source) or "")
            current = str(step.get(key) or "").strip()
            # Only ever replace wording this list wrote, or wording nobody wrote.
            # Rows filled before the marker existed are recognised by their "what".
            ours = step.get(f"{key}_from") == "starter" or _was_ours(step, want)
            if value and value != current and (not current or current == repeated or ours):
                step[key] = value[:2000]
                step[f"{key}_from"] = "starter"
                changed = True
        if want.get("minutes") and not step.get("planned_minutes"):
            step["planned_minutes"] = want["minutes"]
            changed = True
        if not step.get("subtasks") and str(step.get("how") or "").strip() and step.get("how_from") == "starter":
            step["subtasks"] = _plan_substeps(step["how"])
            changed = True
    if not changed:
        return False
    pipeline.update_item_meta(item_id, pipeline.UpdateItemMetaRequest(subtasks=json.dumps(steps, ensure_ascii=False)), user)
    return True
