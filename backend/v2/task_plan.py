"""The end-of-day report, written from the subtasks.

Every subtask carries why it is needed, who does it, how long it should take,
what it actually took, its roadblock, its reports and who signed it off. This
reads all of that back, so the day is reported from what people recorded rather
than from memory.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any



def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def day_report(page: str, tasks: list[dict[str, Any]], on: str = "") -> dict[str, Any]:
    """End of day, written from the data: plans waiting, answers given, work reported.

    ``tasks`` are the page's tasks, each {id, title, steps}: the subtasks carry the
    time, roadblocks, reports and sign-offs the pop-up collected."""
    day = on or datetime.now(timezone.utc).date().isoformat()
    waiting, answered, people = [], [], {}
    planned = actual = 0
    done_steps = total_steps = reports = 0
    roadblocks: list[dict[str, Any]] = []

    for t in tasks:
        for step in t.get("steps") or []:
            total_steps += 1
            status = step.get("status") or ("Done" if step.get("done") else "Open")
            if status == "Done":
                done_steps += 1
            planned += int(step.get("planned_minutes") or 0)
            mins = int(step.get("actual_minutes") or 0)
            actual += mins
            who = step.get("assignee") or ("Bot" if step.get("doer") == "bot" else "Not assigned")
            p = people.setdefault(who, {"who": who, "minutes": 0, "done": 0, "reports": 0, "roadblocks": 0})
            p["minutes"] += mins
            p["done"] += 1 if status == "Done" else 0
            for r in step.get("reports") or []:
                reports += 1
                if (r.get("at") or "").startswith(day):
                    p["reports"] += 1
            block = step.get("roadblock")
            if block and not block.get("resolved_at"):
                p["roadblocks"] += 1
                roadblocks.append({"task": t.get("id"), "title": t.get("title", ""), "step": step.get("text", ""),
                                   "reason": block.get("reason", ""), "waiting_on": block.get("waiting_on") or "", "since": block.get("opened_at") or ""})
            # Who still has to approve this subtask, and who answered today.
            for sign in step.get("signoffs") or []:
                if sign.get("decision") == "waiting":
                    waiting.append({"task": t.get("id"), "title": t.get("title", ""), "step": step.get("text", ""), "who": [sign.get("who", "")]})
                elif (sign.get("at") or "").startswith(day):
                    answered.append({"task": t.get("id"), "title": t.get("title", ""), "step": step.get("text", ""),
                                     "who": sign.get("who", ""), "decision": sign.get("decision", ""), "comment": sign.get("comment", "")})

    return {
        "day": day, "page": page,
        "steps": {"done": done_steps, "total": total_steps},
        "time": {"planned_minutes": planned, "actual_minutes": actual},
        "reports": reports,
        "waiting_for_approval": waiting,
        "answered_today": answered,
        "roadblocks": roadblocks,
        "people": sorted(people.values(), key=lambda p: -p["minutes"]),
    }
