"""Dashboard details for items that live in a Google Sheet, kept in app.db.

The health pages and the Onboarding Tracker read their items from sheets and save nothing of
their own, so a list is keyed by the sheet's own ID for its item (Case ID, Return ID, Person ID …):
it follows the item through refreshes, re-sorted sheets and board-column moves. Same rules as the
audit's subtasks (routes/audit_dashboard.py): 100 per item, 1-500 characters each, the whole list
saved at once.
"""
from __future__ import annotations

import json
from collections import Counter
from hashlib import sha256

from fastapi import HTTPException

from database import get_db
from services.work_item_ops import (
    ASSET_KINDS, OpError, apply_approval_op, apply_asset_op, apply_tag_op, approval_key, clean_tag, parse_tags, work_assets,
)

MAX_SUBTASKS, MAX_TEXT, MAX_KEY = 100, 500, 200


def name_key(value: str | None) -> str:
    return " ".join((value or "").casefold().split())


def require_unique_subtask_names(items: list[dict], previous: list[dict] | None = None) -> None:
    existing = Counter(name_key(item["text"]) for item in previous or [])
    names = Counter(name_key(item["text"]) for item in items)
    for item in items:
        name = name_key(item["text"])
        if names[name] > 1 and names[name] > existing[name]:
            raise HTTPException(409, f'A subtask named "{item["text"]}" already exists on this check.')


def clean(raw) -> list[dict]:
    if not isinstance(raw, list):
        raise HTTPException(422, "subtasks must be a list")
    items = []
    for item in raw:
        if (not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]
                or not isinstance(item.get("text"), str) or not item["text"].strip() or len(item["text"]) > MAX_TEXT):
            raise HTTPException(422, f"Each subtask needs an id and 1-{MAX_TEXT} characters of text")
        items.append({"id": item["id"][:40], "text": item["text"].strip(), "done": bool(item.get("done"))})
    if len(items) > MAX_SUBTASKS:
        raise HTTPException(422, f"An item can hold {MAX_SUBTASKS} subtasks at most")
    return items


def read_all(scope: str) -> dict[str, list[dict]]:
    """Every item's list in one scope ("ops_health:returns"), by item key."""
    with get_db() as conn:
        rows = conn.execute("SELECT item_key, subtasks_json FROM item_subtasks WHERE scope = ?", (scope,)).fetchall()
    return {row["item_key"]: json.loads(row["subtasks_json"]) for row in rows}


def _read_one(conn, scope: str, key: str) -> list[dict]:
    row = conn.execute("SELECT subtasks_json FROM item_subtasks WHERE scope = ? AND item_key = ?", (scope, key)).fetchone()
    return json.loads(row["subtasks_json"]) if row else []


def read_one(scope: str, key: str) -> list[dict]:
    with get_db() as conn:
        return _read_one(conn, scope, key)


def write(scope: str, key: str, raw, user: dict, *, previous: list[dict] | None = None) -> list[dict]:
    """Replace one item's list; an empty list removes its row."""
    if not key or len(key) > MAX_KEY:
        raise HTTPException(422, f"key must be 1-{MAX_KEY} characters")
    items = clean(raw)
    who = user.get("name") or user.get("email") or str(user.get("id"))
    with get_db(write=True) as conn:
        current = _read_one(conn, scope, key)
        if previous is not None and current != previous:
            raise HTTPException(409, "Subtasks changed since you opened this task. Try the change again.")
        require_unique_subtask_names(items, current)
        if items:
            conn.execute(
                "INSERT INTO item_subtasks (scope, item_key, subtasks_json, updated_by, updated_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) "
                "ON CONFLICT(scope, item_key) DO UPDATE SET subtasks_json = excluded.subtasks_json, "
                "updated_by = excluded.updated_by, updated_at = excluded.updated_at",
                (scope, key, json.dumps(items), who),
            )
        else:
            conn.execute("DELETE FROM item_subtasks WHERE scope = ? AND item_key = ?", (scope, key))
    return items


LEVELS = ("RED", "YELLOW", "OK")


def _clean_title(value: str) -> str:
    value = " ".join(str(value).split())
    if len(value) > MAX_TEXT:
        raise HTTPException(422, f"A name can be {MAX_TEXT} characters at most")
    return value


def _clean_level(value: str) -> str:
    value = str(value).strip().upper()
    if value and value not in LEVELS:
        raise HTTPException(422, "level must be RED, YELLOW or OK")
    return value


# What the team may set over the sheet's own value, and how each is checked ("" = back to the sheet's).
OVERRIDES = {"title": _clean_title, "level": _clean_level}


def read_overrides(scope: str) -> dict[str, dict[str, str]]:
    """{field: {item key: value}} for one scope, every field present (empty when nothing is set)."""
    out: dict[str, dict[str, str]] = {"title": {}, "level": {}, "hidden": {}}
    with get_db() as conn:
        rows = conn.execute(
            "SELECT item_key, field, value FROM item_overrides WHERE scope = ? AND field IN ('title', 'level', 'hidden')",
            (scope,),
        ).fetchall()
    for row in rows:
        out[row["field"]][row["item_key"]] = row["value"]
    return out


def hide_board_item(scope: str, key: str, user: dict) -> None:
    """Remove a source card from this dashboard across sheet refreshes."""
    with get_db(write=True) as conn:
        _store_override(conn, scope, key, "hidden", "1", user)


def write_override(scope: str, key: str, field: str, value: str, user: dict) -> str:
    """Set one field of one item on the dashboard; an empty value goes back to the sheet's."""
    if field not in OVERRIDES:
        raise HTTPException(422, f"Unknown field: {field}")
    if not key or len(key) > MAX_KEY:
        raise HTTPException(422, f"key must be 1-{MAX_KEY} characters")
    value = OVERRIDES[field](value)
    with get_db(write=True) as conn:
        _store_override(conn, scope, key, field, value, user)
    return value


def _store_override(conn, scope: str, key: str, field: str, value: str, user: dict) -> None:
    if not value:
        conn.execute("DELETE FROM item_overrides WHERE scope = ? AND item_key = ? AND field = ?", (scope, key, field))
        return
    who = user.get("name") or user.get("email") or str(user.get("id"))
    conn.execute(
        "INSERT INTO item_overrides (scope, item_key, field, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP) "
        "ON CONFLICT(scope, item_key, field) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
        (scope, key, field, value, who),
    )


def _read_details(conn, scope: str, key: str) -> dict:
    details = {"files": [], "tags": [], "approvals": {}, "tag_categories": None}
    rows = conn.execute(
        "SELECT field, value FROM item_overrides WHERE scope = ? AND item_key = ? "
        "AND field IN ('files', 'tags', 'approvals', 'tag_categories')",
        (scope, key),
    )
    for row in rows:
        details[row["field"]] = json.loads(row["value"])
    return details


def _with_tag_catalog(details: dict) -> dict:
    categories = details["tag_categories"]
    tags = details["tags"]
    if categories is None:
        # Existing records stored their selected tags as a flat list.
        categories = [{"name": "Tags", "tags": tags}]
    else:
        listed = {tag.casefold() for category in categories for tag in category["tags"]}
        unlisted = [tag for tag in tags if tag.casefold() not in listed]
        if unlisted:
            if categories:
                first = {**categories[0], "tags": [*categories[0]["tags"], *unlisted]}
                categories = [first, *categories[1:]]
            else:
                categories = [{"name": "Tags", "tags": unlisted}]
    revision = sha256(json.dumps([categories, tags], sort_keys=True).encode()).hexdigest()
    return {**details, "tag_categories": categories, "tag_revision": revision}


def read_details(scope: str, key: str) -> dict:
    with get_db() as conn:
        return _with_tag_catalog(_read_details(conn, scope, key))


def apply_detail_change(scope: str, key: str, change: dict, user: dict) -> dict:
    """Apply one change against the latest version in the write transaction."""
    with get_db(write=True) as conn:
        if key.startswith("manual:") and not _manual_exists(conn, scope, key):
            raise HTTPException(404, "That item is already gone")
        details = _read_details(conn, scope, key)
        field = change["target"]
        try:
            if field == "tags":
                changed = ["tags"] if apply_tag_op(details["tags"], change) else []
            else:
                changed = _apply_file_change(details, change)
        except OpError as exc:
            raise HTTPException(422, str(exc)) from exc
        for changed_field in changed:
            values = details[changed_field]
            _store_override(conn, scope, key, changed_field, json.dumps(values) if values else "", user)
        return _with_tag_catalog(details)


def _apply_file_change(details: dict, change: dict) -> list[str]:
    files, approvals = details["files"], details["approvals"]
    assets = {kind: [file for file in files if file.get("kind", "source") == kind] for kind in ASSET_KINDS}
    if change["target"] == "approvals":
        if change["op"] == "set":
            # Resolve the displayed file by ID so a concurrent reorder cannot review the wrong file.
            position = next((i for i, file in enumerate(work_assets(assets)) if file["id"] == change.get("id")), None)
            if position is None:
                raise OpError("That file is no longer in the review list.")
            change = {**change, "key": approval_key(assets, position)}
        return ["approvals"] if apply_approval_op(assets, approvals, change) else []

    if change["op"] == "add" and isinstance(value := change.get("value"), dict):
        existing = next((file for file in files if file["id"] == value.get("id")), None)
        if existing:
            if existing["url"] != str(value.get("url", "")).strip() or (change.get("kind") and existing.get("kind") != change["kind"]):
                raise OpError("That file ID is already in use")
            return []
    events, approvals_changed = apply_asset_op(assets, approvals, change)
    details["files"] = [file for kind in ASSET_KINDS for file in assets[kind]]
    return (["files"] if events else []) + (["approvals"] if approvals_changed else [])


def save_tag_catalog(scope: str, key: str, categories: list[dict], selected_tags: list[str], revision: str, user: dict) -> dict:
    names: set[str] = set()
    clean = []
    try:
        for category in categories:
            name = category["name"].strip()
            if not name or name.casefold() in names:
                raise OpError("Category names must be nonempty and unique")
            names.add(name.casefold())
            clean.append({"name": name, "tags": parse_tags([clean_tag(tag) for tag in category["tags"]])})
        tags = parse_tags([clean_tag(tag) for tag in selected_tags])
    except OpError as exc:
        raise HTTPException(422, str(exc)) from exc
    available = {tag.casefold() for category in clean for tag in category["tags"]}
    if any(tag.casefold() not in available for tag in tags):
        raise HTTPException(422, "Selected tags must be in a category")

    with get_db(write=True) as conn:
        if key.startswith("manual:") and not _manual_exists(conn, scope, key):
            raise HTTPException(404, "That item is already gone")
        details = _with_tag_catalog(_read_details(conn, scope, key))
        if details["tag_revision"] != revision:
            raise HTTPException(409, "Tags changed since you opened this record. Reload them and try again.")
        _store_override(conn, scope, key, "tag_categories", json.dumps(clean), user)
        _store_override(conn, scope, key, "tags", json.dumps(tags) if tags else "", user)
        return _with_tag_catalog({**details, "tag_categories": clean, "tags": tags})


def read_manual(scope: str) -> list[dict]:
    """Items the team added on the page itself, newest first."""
    with get_db() as conn:
        rows = conn.execute("SELECT id, column_key, title, created_by, created_at FROM item_manual WHERE scope = ? ORDER BY created_at DESC, rowid DESC",
                            (scope,)).fetchall()
    return [dict(row) for row in rows]


def add_manual(conn, scope: str, column: str, title: str, user: dict) -> dict:
    import uuid
    title = " ".join(str(title).split())
    if not title or len(title) > MAX_TEXT:
        raise HTTPException(422, f"A name needs 1-{MAX_TEXT} characters")
    if not column or len(column) > 60:
        raise HTTPException(422, "column must be 1-60 characters")
    item = {"id": uuid.uuid4().hex[:12], "column_key": column, "title": title,
            "created_by": user.get("name") or user.get("email") or str(user.get("id"))}
    conn.execute("INSERT INTO item_manual (id, scope, column_key, title, created_by) VALUES (?, ?, ?, ?, ?)",
                 (item["id"], scope, column, title, item["created_by"]))
    item["created_at"] = conn.execute("SELECT created_at FROM item_manual WHERE id = ?", (item["id"],)).fetchone()[0]
    return item


def delete_manual(scope: str, item_id: str) -> None:
    """Remove an added item with its subtasks and whatever was set on it."""
    key = f"manual:{item_id}"
    with get_db(write=True) as conn:
        if not conn.execute("DELETE FROM item_manual WHERE scope = ? AND id = ?", (scope, item_id)).rowcount:
            raise HTTPException(404, "That item is already gone")
        conn.execute("DELETE FROM item_subtasks WHERE scope = ? AND item_key = ?", (scope, key))
        conn.execute("DELETE FROM item_overrides WHERE scope = ? AND item_key = ?", (scope, key))


def _manual_exists(conn, scope: str, key: str) -> bool:
    return conn.execute("SELECT 1 FROM item_manual WHERE scope = ? AND id = ?", (scope, key[7:])).fetchone() is not None


def is_manual(scope: str, key: str) -> bool:
    if not key.startswith("manual:"):
        return False
    with get_db() as conn:
        return _manual_exists(conn, scope, key)


if __name__ == "__main__":  # self-check, from backend/: python -m services.item_subtasks
    assert clean([{"id": "s1", "text": "  Call vendor ", "done": 1}]) == [{"id": "s1", "text": "Call vendor", "done": True}]
    assert clean([]) == []
    for bad in ("x", [{"id": "", "text": "a"}], [{"id": "s", "text": " "}], [{"id": "s", "text": "a" * 501}],
                [{"id": f"s{i}", "text": "a"} for i in range(101)]):
        try:
            clean(bad)
        except HTTPException as exc:
            assert exc.status_code == 422
        else:
            raise AssertionError(f"accepted {str(bad)[:40]}")
    assert _clean_level(" yellow ") == "YELLOW" and _clean_level("") == "" and _clean_title("  a   b ") == "a b"
    for bad_level in ("URGENT", "green"):
        try:
            _clean_level(bad_level)
        except HTTPException as exc:
            assert exc.status_code == 422
        else:
            raise AssertionError(f"accepted level {bad_level}")
    print("item_subtasks ok")
