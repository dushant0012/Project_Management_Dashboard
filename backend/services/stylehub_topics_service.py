"""Shared, sheet-owned Pic Bank tag catalog; asset assignments stay in StyleHub."""
import hashlib
import json
from pathlib import Path
from threading import RLock
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError, model_validator

from config import settings
from database import get_db
from services.sheets import add_sheet_tab, batch_update, get_spreadsheet_sheets_metadata, read_sheet


MODULE = "stylehub.tagTopics.v1"
ID_PREFIX = "_Topic ID:"
_lock = RLock()


class TagTopic(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=50)
    tags: list[str] = Field(default_factory=list, max_length=1000)


class TagTopics(BaseModel):
    topics: list[TagTopic] = Field(default_factory=list, max_length=50)
    revision: str | None = None

    @model_validator(mode="after")
    def validate_topics(self):
        ids, titles, tags = set(), set(), set()
        for topic in self.topics:
            topic.id = topic.id.strip()
            topic.title = topic.title.strip()
            if not topic.id or topic.id in ids or not topic.title or topic.title.casefold() in titles:
                raise ValueError("Topic IDs and titles must be non-empty and unique")
            ids.add(topic.id)
            titles.add(topic.title.casefold())
            topic.tags = [tag.strip() for tag in topic.tags]
            for tag in topic.tags:
                if not tag or len(tag) > 100 or tag.casefold() in tags:
                    raise ValueError("Tags must be non-empty, at most 100 characters, and assigned to one topic")
                tags.add(tag.casefold())
        return self


def initial_topics() -> TagTopics:
    """Migrate presets and saved tags once; never reintroduce removed sheet tags."""
    topics = json.loads((Path(__file__).resolve().parent.parent / "resources" / "stylehub_tag_presets.json").read_text(encoding="utf-8"))
    with get_db() as conn:
        prefs = conn.execute("SELECT prefs FROM user_ui_prefs WHERE module = ? ORDER BY updated_at DESC", (MODULE,)).fetchall()
        tags = conn.execute("SELECT name FROM stylehub_tags WHERE archived_at IS NULL ORDER BY id").fetchall()
    by_id = {topic["id"]: topic for topic in topics}
    assigned = set()
    # The newest saved category assignment wins when old per-user preferences differ.
    for row in prefs:
        for saved in json.loads(row["prefs"]).get("topics", []):
            target = by_id.get(saved["id"])
            if target is None:
                target = {"id": saved["id"], "title": saved["title"], "tags": []}
                topics.append(target)
                by_id[target["id"]] = target
            for tag in saved.get("tags", []):
                folded = tag.strip().casefold()
                if not folded or folded in assigned:
                    continue
                for topic in topics:
                    topic["tags"] = [item for item in topic["tags"] if item.casefold() != folded]
                target["tags"].append(tag.strip())
                assigned.add(folded)
    seen = {tag.casefold() for topic in topics for tag in topic["tags"]}
    for row in tags:
        tag = row["name"].strip()
        if not tag or tag.casefold() in seen:
            continue
        topic_id = next((prefix for prefix in ("pin", "best", "top", "no") if tag.casefold().startswith(prefix)), "collection")
        by_id[topic_id]["tags"].append(tag)
        seen.add(tag.casefold())
    return TagTopics(topics=topics)


def _sheet(*, refresh: bool = False):
    workbook = settings.STYLEHUB_TAG_CATALOG_SHEET_ID.strip()
    title = settings.STYLEHUB_TAG_CATALOG_TAB.strip()
    if not workbook or not title:
        raise HTTPException(503, "Configure the Pic Bank tag workbook and tab first.")
    sheets = get_spreadsheet_sheets_metadata(workbook, force_refresh=refresh)
    properties = next((item["properties"] for item in sheets if item.get("properties", {}).get("title", "").casefold() == title.casefold()), None)
    return workbook, title, properties


def _range(title: str) -> str:
    return "'" + title.replace("'", "''") + "'!A1:ZZ"


def _revision(values) -> str:
    return hashlib.sha256(json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _topics_from_values(values) -> list[dict]:
    if not values:
        return []
    ids = values[1] if len(values) > 1 else []
    metadata_row = any(str(value).startswith(ID_PREFIX) for value in ids)
    topics = []
    for column, raw_title in enumerate(values[0]):
        title = str(raw_title).strip()
        if not title:
            continue
        raw_id = str(ids[column]) if column < len(ids) else ""
        topic_id = raw_id[len(ID_PREFIX):] if metadata_row and raw_id.startswith(ID_PREFIX) else str(uuid5(NAMESPACE_URL, title.casefold()))
        tags = [str(row[column]).strip() for row in values[2 if metadata_row else 1:] if column < len(row) and str(row[column]).strip()]
        topics.append({"id": topic_id, "title": title, "tags": tags})
    try:
        return [topic.model_dump() for topic in TagTopics(topics=topics).topics]
    except ValidationError as error:
        raise HTTPException(422, "Fix duplicate or invalid category/tag names in the Pic Bank Tags sheet before saving.") from error


def _response(workbook, properties, values):
    return {"topics": _topics_from_values(values), "revision": _revision(values),
            "tab_name": properties["title"],
            "sheet_url": f"https://docs.google.com/spreadsheets/d/{workbook}/edit#gid={properties['sheetId']}"}


def get_topics(user_id: int):
    workbook, title, properties = _sheet()
    if properties is None:
        raise HTTPException(503, "The Pic Bank Tags worksheet has not been initialized.")
    return _response(workbook, properties, read_sheet(workbook, _range(properties["title"])))


def save_topics(user_id: int, payload: TagTopics, *, initialize: bool = False):
    with _lock:
        workbook, title, properties = _sheet(refresh=True)
        if properties is None:
            if not initialize:
                raise HTTPException(404, "The Pic Bank Tags worksheet no longer exists.")
            sheet_id = add_sheet_tab(workbook, title)
            if sheet_id is None:
                raise HTTPException(502, "Could not create the Pic Bank Tags worksheet.")
            workbook, title, properties = _sheet(refresh=True)
            if properties is None:
                raise HTTPException(502, "Could not read the new Pic Bank Tags worksheet.")
            existing = []
        else:
            existing = read_sheet(workbook, _range(properties["title"]))
            if initialize:
                return _response(workbook, properties, existing)
            if payload.revision != _revision(existing):
                raise HTTPException(409, "The tag sheet changed. Refresh the tags and try again.")
        topics = payload.topics
        matrix = [[topic.title for topic in topics], [ID_PREFIX + topic.id for topic in topics]]
        for row in range(max((len(topic.tags) for topic in topics), default=0)):
            matrix.append([topic.tags[row] if row < len(topic.tags) else "" for topic in topics])
        grid = properties.get("gridProperties", {})
        rows = max(2, len(matrix), len(existing))
        columns = max(1, len(topics), max((len(row) for row in existing), default=0))
        requests = []
        if rows > grid.get("rowCount", 1000):
            requests.append({"appendDimension": {"sheetId": properties["sheetId"], "dimension": "ROWS", "length": rows - grid.get("rowCount", 1000)}})
        if columns > grid.get("columnCount", 26):
            requests.append({"appendDimension": {"sheetId": properties["sheetId"], "dimension": "COLUMNS", "length": columns - grid.get("columnCount", 26)}})
        # Atomic literal-text write, clearing removed tags/categories in the same request.
        requests.extend([
            {"updateCells": {"range": {"sheetId": properties["sheetId"], "startRowIndex": 0, "endRowIndex": rows, "startColumnIndex": 0, "endColumnIndex": columns},
                             "rows": [{"values": [{"userEnteredValue": {"stringValue": value}} for value in row]} for row in matrix], "fields": "userEnteredValue"}},
            {"updateDimensionProperties": {"range": {"sheetId": properties["sheetId"], "dimension": "ROWS", "startIndex": 1, "endIndex": 2}, "properties": {"hiddenByUser": True}, "fields": "hiddenByUser"}},
        ])
        batch_update(workbook, requests)
        return _response(workbook, properties, read_sheet(workbook, _range(properties["title"])))
