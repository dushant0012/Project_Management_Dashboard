"""Small, pure edits to the JSON lists that tasks and audit checks carry.

Task Management keeps steps (nested), checklists, tags, files and approvals as
JSON on rows other tabs also read; Audit keeps tags and subtasks inside each
check's data_json. Sending a whole list back on every edit loses a teammate's
change made in between, and for the few tasks that still hold legacy base64
files it re-uploads megabytes. So the routes send small ops and these functions
apply them to the latest stored value inside the caller's lock or transaction.
Nothing in this module touches the database.

Compatibility: Task Sheet reads steps as {id, text, done} only, so every step
keeps those three keys on every write, and any other key a step already has is
left exactly as it was. Approvals stay keyed "<images|videos>_<index>" over the
combined images-then-videos list, the scheme Task Management and the Designer
task tracker already share.
"""
from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone
from typing import Any

MAX_DEPTH = 5
MAX_STEPS = 500
MAX_LIST_ITEMS = 200
MAX_TAGS = 30
MAX_TAG_LENGTH = 40
MAX_TEXT = 500
MAX_NOTES = 20_000
MAX_NAME = 200
MAX_URL = 2_000

STEP_STATUSES = ("Open", "Working on it", "Stuck", "Done")
PRIORITIES = ("Urgent", "High", "Medium", "Low")
APPROVAL_STATUSES = ("Pending", "Approved", "Changes Requested", "Rejected")
ASSET_KINDS = ("source", "images", "videos")

_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TRACKER_VIDEO_URL = re.compile(
    r"^(data:video|blob:)|\.(mp4|webm|ogg|mov|m4v|mkv|flv|avi)(\?|#|$)|youtube\.com|youtu\.be|vimeo\.com|loom\.com|streamable\.com|wistia\.com"
    r"|drive\.google\.com/file/d/[^/]+|[?&]id=[^&]+",
    re.IGNORECASE,
)
_IMAGE_URL = re.compile(r"\.(png|jpe?g|gif|webp|svg)(\?.*)?$", re.IGNORECASE)
_VIDEO_URL = re.compile(r"\.(mp4|webm|mov|m4v|ogv)(\?.*)?$", re.IGNORECASE)


class OpError(ValueError):
    """The request asked for something impossible: unknown id, bad value, limit."""


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def new_id(prefix: str) -> str:
    return f"{prefix}{secrets.token_hex(5)}"


def quoted(text: str) -> str:
    text = " ".join(str(text).split())
    return f"“{text[:60]}{'…' if len(text) > 60 else ''}”"


# ---------------------------------------------------------------- value checks
def _text(value: Any, limit: int = MAX_TEXT, *, field: str = "text") -> str:
    if not isinstance(value, str):
        raise OpError(f"{field} must be text")
    cleaned = value.strip()
    if not cleaned:
        raise OpError(f"{field} cannot be empty")
    if len(cleaned) > limit:
        raise OpError(f"{field} is longer than {limit} characters")
    return cleaned


def _optional_text(value: Any, limit: int, field: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise OpError(f"{field} must be text")
    cleaned = value.strip()
    if len(cleaned) > limit:
        raise OpError(f"{field} is longer than {limit} characters")
    return cleaned or None


def _optional_date(value: Any, field: str) -> str | None:
    if value in (None, ""):
        return None
    if not isinstance(value, str) or not _DATE.match(value):
        raise OpError(f"{field} must be a date (YYYY-MM-DD)")
    return value


def _choice(value: Any, choices: tuple[str, ...], field: str) -> str:
    if value not in choices:
        raise OpError(f"{field} must be one of: {', '.join(choices)}")
    return value


def _client_id(value: Any, existing: set[str], prefix: str) -> str:
    """Use the id the browser made (it renders the row before the server
    answers) when it is well formed and unused; otherwise make one."""
    if isinstance(value, str) and _ID.match(value) and value not in existing:
        return value
    candidate = new_id(prefix)
    while candidate in existing:
        candidate = new_id(prefix)
    return candidate


def _http_url(value: Any) -> str:
    url = _text(value, MAX_URL, field="link")
    if not re.match(r"^https?://", url, re.IGNORECASE):
        raise OpError("Only http:// or https:// links can be added")
    return url


def _move(items: list, index: int, to_index: Any) -> None:
    if not isinstance(to_index, int) or to_index < 0:
        raise OpError("index must be a whole number, 0 or more")
    item = items.pop(index)
    items.insert(min(to_index, len(items)), item)


def _insert(items: list, item: Any, index: Any) -> None:
    if isinstance(index, int) and 0 <= index <= len(items):
        items.insert(index, item)
    else:
        items.append(item)


# ---------------------------------------------------------------- steps
def normalize_step(step: dict) -> dict:
    """Make sure a stored step carries `text` and `done`, the two keys Task
    Sheet reads. Older Task Management builds wrote `title`/`completed`
    instead; those keys are kept, the missing pair is added."""
    if not isinstance(step.get("text"), str) or not step.get("text"):
        step["text"] = str(step.get("title") or step.get("text") or "Untitled step")
    if not isinstance(step.get("done"), bool):
        status = step.get("status")
        step["done"] = bool(step.get("completed")) if status is None else status == "Done"
    children = step.get("subtasks")
    if isinstance(children, list):
        for child in children:
            if isinstance(child, dict):
                normalize_step(child)
    return step


def step_status(step: dict) -> str:
    status = step.get("status")
    if status in STEP_STATUSES:
        return status
    return "Done" if step.get("done") else "Open"


def parse_steps(raw: Any) -> list[dict]:
    if isinstance(raw, list):
        return [normalize_step(s) for s in raw if isinstance(s, dict)]
    return []


def count_work(steps: list, checklist: list) -> dict:
    """Count subtasks and checklist ticks separately, including nested work."""
    total, done = count_steps(steps)
    checks = parse_checklist(checklist)
    result = {"steps_total": total, "steps_done": done,
              "checklist_total": len(checks), "checklist_done": sum(bool(c["done"]) for c in checks)}
    for step in steps:
        child = count_work(step.get("subtasks") or [], step.get("checklist") or [])
        result["checklist_total"] += child["checklist_total"]
        result["checklist_done"] += child["checklist_done"]
    return result


def count_steps(steps: list) -> tuple[int, int]:
    """(total, done) over the whole tree."""
    total = done = 0
    for step in steps:
        if not isinstance(step, dict):
            continue
        total += 1
        done += 1 if step_status(step) == "Done" else 0
        children = step.get("subtasks")
        if isinstance(children, list):
            sub_total, sub_done = count_steps(children)
            total += sub_total
            done += sub_done
    return total, done


def _all_ids(steps: list, into: set[str] | None = None) -> set[str]:
    into = set() if into is None else into
    for step in steps:
        if isinstance(step, dict):
            into.add(str(step.get("id")))
            if isinstance(step.get("subtasks"), list):
                _all_ids(step["subtasks"], into)
    return into


def _children(step: dict) -> list:
    if not isinstance(step.get("subtasks"), list):
        step["subtasks"] = []
    return step["subtasks"]


def find_step(steps: list, path: list[str]) -> tuple[list, int, dict]:
    """(sibling list, index, step) for the step at `path` (ids from the top)."""
    if not path:
        raise OpError("A step path is required")
    siblings = steps
    for depth, step_id in enumerate(path):
        index = next((i for i, s in enumerate(siblings) if isinstance(s, dict) and str(s.get("id")) == step_id), -1)
        if index < 0:
            raise OpError("That step no longer exists. Refresh to see the latest version.")
        if depth == len(path) - 1:
            return siblings, index, siblings[index]
        siblings = _children(siblings[index])
    raise OpError("That step no longer exists.")  # unreachable; keeps type checkers calm


def _apply_step_fields(step: dict, value: dict, events: list[str], label: str) -> None:
    if not isinstance(value, dict) or not value:
        raise OpError("Nothing to change")
    unknown = set(value) - {"text", "status", "done", "priority", "assignee", "start_date", "due_date", "notes"} - set(WORK_FIELDS)
    if unknown:
        raise OpError(f"Unknown step field: {sorted(unknown)[0]}")
    _apply_work_fields(step, value, events, label)
    if "text" in value:
        text = _text(value["text"])
        if text != step.get("text"):
            events.append(f"renamed subtask {quoted(step.get('text', ''))} to {quoted(text)}")
            step["text"] = text
    if "status" in value or "done" in value:
        before = step_status(step)
        if "status" in value:
            status = _choice(value["status"], STEP_STATUSES, "status")
        else:
            if not isinstance(value["done"], bool):
                raise OpError("done must be true or false")
            status = "Done" if value["done"] else ("Open" if before == "Done" else before)
        step["status"] = status
        step["done"] = status == "Done"
        if status != before:
            if status == "Done":
                events.append(f"completed subtask {label}")
            elif before == "Done":
                events.append(f"reopened subtask {label} ({status})")
            else:
                events.append(f"set subtask {label} to {status}")
    if "priority" in value:
        # "" is a priority someone cleared on purpose; None stays "never set".
        priority = value["priority"] if value["priority"] in (None, "") else _choice(value["priority"], PRIORITIES, "priority")
        if priority != step.get("priority"):
            step["priority"] = priority
            events.append(f"set priority of subtask {label} to {priority or 'none'}")
    if "assignee" in value:
        assignee = _optional_text(value["assignee"], 120, "assignee")
        if assignee != step.get("assignee"):
            step["assignee"] = assignee
            events.append(f"assigned subtask {label} to {assignee}" if assignee else f"unassigned subtask {label}")
    for key, word in (("start_date", "start date"), ("due_date", "due date")):
        if key in value:
            date = _optional_date(value[key], key)
            if date != step.get(key):
                step[key] = date
                events.append(f"set {word} of subtask {label} to {date}" if date else f"cleared {word} of subtask {label}")
    if "notes" in value:
        notes = _optional_text(value["notes"], MAX_NOTES, "notes") or ""
        if notes != (step.get("notes") or ""):
            step["notes"] = notes
            events.append(f"edited notes on subtask {label}")


# Work data a subtask collects, so a manager can see how the work really went:
# planned vs actual time, who does it (bot, a person, an approval), flags,
# where to do it, the roadblock that stopped it and each report on it.
WORK_FIELDS = ("planned_minutes", "actual_minutes", "timer_started_at", "doer", "approver", "flags", "where_url", "roadblock", "reports", "why", "how", "signoffs")
DECISIONS = ("waiting", "approved", "no", "need_info", "done")
MAX_SIGNOFFS = 8
DOERS = ("bot", "human", "approval")
MAX_FLAGS = 10
MAX_REPORTS = 200
_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$")


def _minutes(value: Any, field: str, limit: int = 100_000) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0 or value > limit:
        raise OpError(f"{field} must be minutes between 0 and {limit}")
    return int(round(value))


def _optional_iso(value: Any, field: str) -> str | None:
    if value in (None, ""):
        return None
    if not isinstance(value, str) or not _ISO.match(value):
        raise OpError(f"{field} must be a date and time")
    return value


def _clean_roadblock(value: Any) -> dict | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise OpError("roadblock must be an object")
    out = {
        "reason": _text(value.get("reason"), 1000, field="roadblock reason"),
        "waiting_on": _optional_text(value.get("waiting_on"), 120, "waiting on"),
        "opened_at": _optional_iso(value.get("opened_at"), "opened_at") or now_iso(),
        "opened_by": _optional_text(value.get("opened_by"), 120, "opened_by"),
        "resolved_at": _optional_iso(value.get("resolved_at"), "resolved_at"),
        "resolution": _optional_text(value.get("resolution"), 1000, "resolution"),
        "minutes_lost": _minutes(value.get("minutes_lost"), "minutes_lost"),
    }
    return out


def _clean_report(value: Any, seen: set[str]) -> dict:
    if not isinstance(value, dict):
        raise OpError("Each report must be an object")
    rid = value.get("id")
    if not isinstance(rid, str) or not _ID.match(rid) or rid in seen:
        rid = new_id("r")
    seen.add(rid)
    proof = value.get("proof")
    return {
        "id": rid,
        "at": _optional_iso(value.get("at"), "report time") or now_iso(),
        "by": _optional_text(value.get("by"), 120, "report by"),
        "text": _text(value.get("text"), 2000, field="report"),
        "qty": _minutes(value.get("qty"), "qty", 1_000_000),
        "minutes": _minutes(value.get("minutes"), "report minutes"),
        "proof": _http_url(proof) if proof else None,
    }


def _clean_signoff(value: Any) -> dict:
    """One person's answer on a subtask: approve, no, need info or done, with a comment."""
    if not isinstance(value, dict):
        raise OpError("each sign-off must be an object")
    who = _text(value.get("who"), 80, field="who")
    decision = _choice(value.get("decision") or "waiting", DECISIONS, "decision")
    return {"who": who, "decision": decision,
            "comment": _optional_text(value.get("comment"), 1000, "comment") or "",
            "at": _optional_iso(value.get("at"), "at") or now_iso()}


def _apply_work_fields(step: dict, value: dict, events: list[str], label: str) -> None:
    for key, word in (("planned_minutes", "planned time"), ("actual_minutes", "time spent")):
        if key in value:
            mins = _minutes(value[key], key)
            if mins != step.get(key):
                step[key] = mins
                events.append(f"set {word} on subtask {label} to {mins} min" if mins is not None else f"cleared {word} on subtask {label}")
    if "timer_started_at" in value:
        step["timer_started_at"] = _optional_iso(value["timer_started_at"], "timer_started_at")
    if "doer" in value:
        doer = None if value["doer"] in (None, "") else _choice(value["doer"], DOERS, "doer")
        if doer != step.get("doer"):
            step["doer"] = doer
            events.append(f"set subtask {label} to be done by {doer or 'anyone'}")
    if "approver" in value:
        approver = _optional_text(value["approver"], 120, "approver")
        if approver != step.get("approver"):
            step["approver"] = approver
            events.append(f"set {approver} to approve subtask {label}" if approver else f"cleared the approver of subtask {label}")
    if "flags" in value:
        flags = value["flags"] or []
        if not isinstance(flags, list) or len(flags) > MAX_FLAGS:
            raise OpError(f"flags must be a list of up to {MAX_FLAGS}")
        clean = list(dict.fromkeys(_text(f, 40, field="flag") for f in flags))
        if clean != (step.get("flags") or []):
            step["flags"] = clean
            events.append(f"flagged subtask {label}: {', '.join(clean)}" if clean else f"cleared flags on subtask {label}")
    if "where_url" in value:
        step["where_url"] = _http_url(value["where_url"]) if value["where_url"] else None
    if "roadblock" in value:
        before = step.get("roadblock")
        block = _clean_roadblock(value["roadblock"])
        step["roadblock"] = block
        if block and not block["resolved_at"] and not (before and not before.get("resolved_at")):
            events.append(f"reported a roadblock on subtask {label}: {block['reason']}")
        elif block and block["resolved_at"] and before and not before.get("resolved_at"):
            events.append(f"solved the roadblock on subtask {label}")
    if "why" in value:
        why = _optional_text(value["why"], 2000, "why")
        if why != step.get("why"):
            step["why"] = why
            step.pop("why_from", None)
    if "how" in value:
        how = _optional_text(value["how"], 2000, "how")
        if how != step.get("how"):
            step["how"] = how
            step.pop("how_from", None)  # a person wrote this: the starter list must not overwrite it
            events.append(f"wrote why subtask {label} is needed" if why else f"cleared the reason on subtask {label}")
    if "signoffs" in value:
        rows = value["signoffs"] or []
        if not isinstance(rows, list) or len(rows) > MAX_SIGNOFFS:
            raise OpError(f"signoffs must be a list of up to {MAX_SIGNOFFS}")
        clean: list[dict] = []
        for r in rows:
            one = _clean_signoff(r)
            clean = [c for c in clean if c["who"] != one["who"]] + [one]  # one answer per person
        before = {c["who"]: c["decision"] for c in (step.get("signoffs") or [])}
        for c in clean:
            if before.get(c["who"]) != c["decision"] and c["decision"] != "waiting":
                word = {"approved": "approved", "no": "said no to", "need_info": "asked for more on", "done": "marked done"}[c["decision"]]
                events.append(f"{c['who']} {word} subtask {label}")
        step["signoffs"] = clean
    if "reports" in value:
        reports = value["reports"] or []
        if not isinstance(reports, list) or len(reports) > MAX_REPORTS:
            raise OpError(f"reports must be a list of up to {MAX_REPORTS}")
        seen: set[str] = set()
        clean = [_clean_report(r, seen) for r in reports]
        if len(clean) > len(step.get("reports") or []):
            events.append(f"reported on subtask {label}: {clean[-1]['text'][:120]}")
        step["reports"] = clean


def apply_step_op(steps: list, op: dict) -> list[str]:
    """Apply one steps op in place; returns readable event lines."""
    kind = op.get("op")
    path = [str(p) for p in (op.get("path") or [])]
    events: list[str] = []
    if kind == "add":
        siblings = steps if not path else _children(find_step(steps, path)[2])
        if len(path) + 1 > MAX_DEPTH:
            raise OpError(f"Steps can be nested {MAX_DEPTH} levels deep at most")
        if count_steps(steps)[0] >= MAX_STEPS:
            raise OpError(f"A task can hold {MAX_STEPS} steps at most")
        value = op.get("value") if isinstance(op.get("value"), dict) else {}
        text = _text(value.get("text"))
        step = {"id": _client_id(value.get("id"), _all_ids(steps), "s"), "text": text, "done": False,
                "status": "Open", "created_at": now_iso()}
        extra = {k: v for k, v in value.items() if k not in {"id", "text"}}
        if extra:
            _apply_step_fields(step, extra, [], quoted(text))
        _insert(siblings, step, op.get("index"))
        events.append(f"added subtask {quoted(text)}" if not path else f"added subtask {quoted(text)}")
        return events
    siblings, index, step = find_step(steps, path)
    label = quoted(step.get("text", ""))
    if kind == "update":
        _apply_step_fields(step, op.get("value"), events, label)
    elif kind == "delete":
        siblings.pop(index)
        events.append(f"deleted subtask {label}")
    elif kind == "move":
        _move(siblings, index, op.get("index"))
        events.append(f"moved subtask {label}")
    else:
        raise OpError(f"Unknown steps op: {kind}")
    return events


# ---------------------------------------------------------------- checklist
def parse_checklist(raw: Any) -> list[dict]:
    if not isinstance(raw, list):
        return []
    items = []
    for index, item in enumerate(raw):
        if isinstance(item, dict) and isinstance(item.get("text"), str):
            # A stable id for an item stored without one, so it can be ticked.
            items.append({**item, "id": str(item.get("id") or f"legacy-{index}"), "done": bool(item.get("done"))})
    return items


def apply_checklist_op(items: list, op: dict) -> list[str]:
    kind = op.get("op")
    if kind == "add":
        if len(items) >= MAX_LIST_ITEMS:
            raise OpError(f"A checklist can hold {MAX_LIST_ITEMS} items at most")
        value = op.get("value") if isinstance(op.get("value"), dict) else {}
        text = _text(value.get("text"))
        item = {"id": _client_id(value.get("id"), {str(i.get("id")) for i in items}, "c"), "text": text, "done": False}
        _insert(items, item, op.get("index"))
        return [f"added checklist item {quoted(text)}"]
    index = next((i for i, item in enumerate(items) if str(item.get("id")) == str(op.get("id"))), -1)
    if index < 0:
        raise OpError("That checklist item no longer exists. Refresh to see the latest version.")
    item = items[index]
    label = quoted(item.get("text", ""))
    if kind == "update":
        value = op.get("value")
        if not isinstance(value, dict) or not value or set(value) - {"text", "done"}:
            raise OpError("A checklist item can change only its text or done state")
        events = []
        if "text" in value:
            text = _text(value["text"])
            if text != item["text"]:
                events.append(f"renamed checklist item {label} to {quoted(text)}")
                item["text"] = text
        if "done" in value:
            if not isinstance(value["done"], bool):
                raise OpError("done must be true or false")
            if value["done"] != item["done"]:
                item["done"] = value["done"]
                events.append(f"{'checked' if value['done'] else 'unchecked'} {label}")
        return events
    if kind == "delete":
        items.pop(index)
        return [f"removed checklist item {label}"]
    if kind == "move":
        _move(items, index, op.get("index"))
        return [f"moved checklist item {label}"]
    raise OpError(f"Unknown checklist op: {kind}")


# ---------------------------------------------------------------- tags
def clean_tag(value: Any) -> str:
    tag = " ".join(_text(value, MAX_TAG_LENGTH * 4, field="tag").split())
    if len(tag) > MAX_TAG_LENGTH:
        raise OpError(f"A tag can be {MAX_TAG_LENGTH} characters at most")
    return tag


def parse_tags(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    tags = []
    for tag in raw:
        if isinstance(tag, str) and tag.strip() and tag.strip().casefold() not in seen:
            seen.add(tag.strip().casefold())
            tags.append(tag.strip())
    return tags


def apply_tag_op(tags: list, op: dict) -> list[str]:
    tag = clean_tag(op.get("value"))
    folded = tag.casefold()
    present = next((t for t in tags if t.casefold() == folded), None)
    if op.get("op") == "add":
        if present:
            return []
        if len(tags) >= MAX_TAGS:
            raise OpError(f"{MAX_TAGS} tags at most")
        tags.append(tag)
        return [f"added tag {quoted(tag)}"]
    if op.get("op") == "delete":
        if not present:
            return []
        tags.remove(present)
        return [f"removed tag {quoted(present)}"]
    raise OpError(f"Unknown tags op: {op.get('op')}")


# ---------------------------------------------------------------- files
def _link_kind(url: str) -> str:
    if _VIDEO_URL.search(url):
        return "videos"
    if _IMAGE_URL.search(url):
        return "images"
    return "source"


def _link_name(url: str) -> str:
    tail = url.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
    if "docs.google.com/spreadsheets" in url:
        return "Google Sheet"
    if "docs.google.com/document" in url:
        return "Google Doc"
    if "drive.google.com" in url:
        return "Drive file"
    return (tail or url)[:MAX_NAME]


def parse_assets(raw: Any) -> dict[str, list]:
    """task_assets as {source, images, videos}; unknown top-level keys kept."""
    assets = dict(raw) if isinstance(raw, dict) else {}
    for kind in ASSET_KINDS:
        assets[kind] = [a for a in assets.get(kind) or [] if isinstance(a, dict)] if isinstance(assets.get(kind), list) else []
    return assets


def work_assets(assets: dict) -> list[dict]:
    """The images-then-videos list the approval keys index into."""
    return [*assets.get("images", []), *assets.get("videos", [])]


def is_video_asset(asset: dict) -> bool:
    """Video or image for approval keys: the same test Task Tracker uses."""
    return (asset.get("isVideo") is True or asset.get("kind") == "videos"
            or bool(_TRACKER_VIDEO_URL.search(str(asset.get("url") or "").strip())))


def _key_for(asset: dict, position: int) -> str:
    return f"{'videos' if is_video_asset(asset) else 'images'}_{position}"


def approval_key(assets: dict, position: int) -> str:
    return _key_for(work_assets(assets)[position], position)


def asset_ref(asset: dict, bucket: str, index: int) -> str:
    """A file's id; older uploads saved without one are addressed by place."""
    return str(asset.get("id") or f"{bucket}-{index}")


def _rekey_approvals(approvals: dict, before: list[dict], after: list[dict]) -> bool:
    """Keys are positions in the images-then-videos list, so adding or
    removing a file moves the others; keep each approval on its own file."""
    moved: dict = {}
    for position, asset in enumerate(before):
        old = _key_for(asset, position)
        if old not in approvals:
            continue
        new_position = next((i for i, a in enumerate(after) if a is asset), -1)
        if new_position >= 0:
            moved[_key_for(asset, new_position)] = approvals[old]
    stale = {_key_for(asset, position) for position, asset in enumerate(before)}
    if all(approvals.get(k) == moved.get(k) for k in stale | set(moved)):
        return False
    for key in stale:
        approvals.pop(key, None)
    approvals.update(moved)
    return True


def apply_asset_op(assets: dict, approvals: dict, op: dict) -> tuple[list[str], bool]:
    """Task-level files (task_assets). Returns (events, approvals changed):
    adding or removing a work file re-keys the approvals after it."""
    kind = op.get("op")
    work_before = work_assets(assets)
    if kind == "add":
        value = op.get("value") if isinstance(op.get("value"), dict) else {}
        url = _http_url(value.get("url"))
        bucket = op.get("kind") or _link_kind(url)
        if bucket not in ASSET_KINDS:
            raise OpError("kind must be source, images or videos")
        if sum(len(assets[k]) for k in ASSET_KINDS) >= MAX_LIST_ITEMS:
            raise OpError(f"A task can hold {MAX_LIST_ITEMS} files at most")
        name = _optional_text(value.get("name"), MAX_NAME, "name") or _link_name(url)
        existing = {str(a.get("id")) for k in ASSET_KINDS for a in assets[k]}
        asset = {"id": _client_id(value.get("id"), existing, "f"), "name": name, "url": url,
                 "isVideo": bucket == "videos", "kind": bucket, "addedAt": now_iso()}
        assets[bucket].append(asset)
        return [f"added file {quoted(name)}"], _rekey_approvals(approvals, work_before, work_assets(assets))
    target_id = str(op.get("id"))
    for bucket in ASSET_KINDS:
        index = next((i for i, a in enumerate(assets[bucket]) if asset_ref(a, bucket, i) == target_id), -1)
        if index < 0:
            continue
        asset = assets[bucket][index]
        label = quoted(asset.get("name") or "file")
        if kind == "update":
            value = op.get("value")
            if not isinstance(value, dict) or set(value) != {"name"}:
                raise OpError("A file can change only its name")
            asset["name"] = _text(value["name"], MAX_NAME, field="name")
            return [f"renamed file {label} to {quoted(asset['name'])}"], False
        if kind == "delete":
            assets[bucket].pop(index)
            return [f"removed file {label}"], _rekey_approvals(approvals, work_before, work_assets(assets))
        raise OpError(f"Unknown files op: {kind}")
    raise OpError("That file no longer exists. Refresh to see the latest version.")


def apply_approval_op(assets: dict, approvals: dict, op: dict) -> list[str]:
    work = work_assets(assets)
    if op.get("op") == "set_all":
        status = _choice(op.get("status"), APPROVAL_STATUSES, "status")
        if not work:
            raise OpError("There are no work files to review yet")
        for position in range(len(work)):
            approvals[approval_key(assets, position)] = {"m1": status == "Approved", "m2": status == "Approved", "status": status}
        return [f"marked all work files {status}"]
    if op.get("op") == "set":
        key = str(op.get("key") or "")
        valid = {approval_key(assets, position): work[position] for position in range(len(work))}
        if key not in valid:
            raise OpError("That file is not in the review list any more. Refresh to see the latest version.")
        value = op.get("value")
        if not isinstance(value, dict) or not value or set(value) - {"m1", "m2", "status"}:
            raise OpError("An approval can change only m1, m2 or status")
        record = dict(approvals.get(key) or {"m1": False, "m2": False, "status": "Pending"})
        label = quoted(valid[key].get("name") or "file")
        events = []
        for flag, who in (("m1", "Manager 1"), ("m2", "Manager 2")):
            if flag in value:
                if not isinstance(value[flag], bool):
                    raise OpError(f"{flag} must be true or false")
                if value[flag] != record.get(flag):
                    events.append(f"{who} {'approved' if value[flag] else 'un-approved'} {label}")
                record[flag] = value[flag]
        if "status" in value:
            status = _choice(value["status"], APPROVAL_STATUSES, "status")
            if status != record.get("status"):
                events.append(f"set {label} to {status}")
            record["status"] = status
        approvals[key] = record
        return events
    raise OpError(f"Unknown approvals op: {op.get('op')}")


# ---------------------------------------------------------------- step files
def apply_step_file_op(files: list, op: dict) -> list[str]:
    """Files attached to a step live inside the step (a flat list)."""
    kind = op.get("op")
    if kind == "add":
        if len(files) >= MAX_LIST_ITEMS:
            raise OpError(f"A step can hold {MAX_LIST_ITEMS} files at most")
        value = op.get("value") if isinstance(op.get("value"), dict) else {}
        url = _http_url(value.get("url"))
        name = _optional_text(value.get("name"), MAX_NAME, "name") or _link_name(url)
        files.append({"id": _client_id(value.get("id"), {str(f.get("id")) for f in files}, "f"), "name": name,
                      "url": url, "kind": _link_kind(url), "added_at": now_iso()})
        return [f"added file {quoted(name)}"]
    index = next((i for i, f in enumerate(files) if str(f.get("id")) == str(op.get("id"))), -1)
    if index < 0:
        raise OpError("That file no longer exists. Refresh to see the latest version.")
    label = quoted(files[index].get("name") or "file")
    if kind == "delete":
        files.pop(index)
        return [f"removed file {label}"]
    if kind == "update":
        value = op.get("value")
        if not isinstance(value, dict) or set(value) != {"name"}:
            raise OpError("A file can change only its name")
        files[index]["name"] = _text(value["name"], MAX_NAME, field="name")
        return [f"renamed file {label} to {quoted(files[index]['name'])}"]
    raise OpError(f"Unknown files op: {kind}")


# ---------------------------------------------------------------- dispatcher
def apply_ops(state: dict, ops: list[dict]) -> tuple[set[str], list[tuple[str, str]]]:
    """Apply ops to `state` in place.

    state keys (only those the ops need are required):
      steps: list            top-level steps (subtasks JSON)
      checklist: list        task checklist
      tags: list             task tags
      files: dict            task_assets {source, images, videos}
      approvals: dict        task_approvals
    Returns (changed state keys, [(scope, event_text)]). A step-scoped op
    (non-empty `step_path`) edits that step's own checklist / tags / files and
    marks "steps" changed. The scope is the step path the event belongs to
    ("" = the task): the step that changed, or for an add the parent it was
    added under, so the event shows in that step's pop-up and every parent's.
    """
    changed: set[str] = set()
    events: list[tuple[str, str]] = []
    for op in ops:
        target = op.get("target")
        step_path = [str(p) for p in (op.get("step_path") or [])]
        scope = "/".join(step_path)
        if target == "steps":
            lines = apply_step_op(state["steps"], op)
            changed.add("steps")
            scope = "/".join(str(p) for p in (op.get("path") or []))
        elif step_path:
            step = find_step(state["steps"], step_path)[2]
            if target == "checklist":
                step["checklist"] = parse_checklist(step.get("checklist"))
                lines = apply_checklist_op(step["checklist"], op)
            elif target == "tags":
                step["tags"] = parse_tags(step.get("tags"))
                lines = apply_tag_op(step["tags"], op)
            elif target == "files":
                step["files"] = [f for f in step.get("files") or [] if isinstance(f, dict)]
                lines = apply_step_file_op(step["files"], op)
            else:
                raise OpError(f"{target} cannot be used on a step")
            changed.add("steps")
        elif target == "checklist":
            lines = apply_checklist_op(state["checklist"], op)
            changed.add("checklist")
        elif target == "tags":
            lines = apply_tag_op(state["tags"], op)
            changed.add("tags")
        elif target == "files":
            lines, approvals_moved = apply_asset_op(state["files"], state["approvals"], op)
            changed.update({"files", "approvals"} if approvals_moved else {"files"})
        elif target == "approvals":
            lines = apply_approval_op(state["files"], state["approvals"], op)
            changed.add("approvals")
        else:
            raise OpError(f"Unknown target: {target}")
        events.extend((scope, line) for line in lines)
    return changed, events
