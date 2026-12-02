"""The Task Management worksheet uses the same editable tag format as panel tags."""
import threading

from fastapi import HTTPException
from config import settings
from routes import custom_pages as catalogs

TAB_NAME = "Task Management"
_lock = threading.RLock()


def _spreadsheet_id():
    value = str(settings.CUSTOM_PAGE_TAG_CATALOG_SHEET_ID or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="Configure the tags workbook to use Task Management tags")
    return value


def _state(tab_name=TAB_NAME):
    spreadsheet_id = _spreadsheet_id()
    sheets = catalogs.get_spreadsheet_sheets_metadata(spreadsheet_id, force_refresh=True)
    sheet = next((item for item in sheets if str(item.get("properties", {}).get("title", "")).casefold() == tab_name.casefold()), None)
    title = (sheet or {}).get("properties", {}).get("title", tab_name)
    values = catalogs.read_sheet(spreadsheet_id, catalogs._quoted_sheet_range(title, "A1:ZZ")) if sheet else []
    categories, records = catalogs._tag_matrix_from_values(values or [])
    return spreadsheet_id, sheets, sheet, title, values or [], categories, records


def initialize(categories=None):
    """Create once. Never replace an existing Task Management worksheet."""
    with _lock:
        spreadsheet_id, _, sheet, title, _, _, _ = _state()
        if not sheet:
            catalogs._write_tag_catalog_worksheet(spreadsheet_id, TAB_NAME, categories if categories is not None else catalogs._default_tag_catalog(""), [], existing_values=[])
        return {"created": sheet is None, "tab_name": title, "sheet_url": catalogs._tag_catalog_sheet_url(spreadsheet_id, title)}


def initialize_bot_management():
    """Copy the existing tag catalog once; preserve both tabs and their records."""
    with _lock:
        spreadsheet_id, _, sheet, title, _, _, _ = _state("Bot Management")
        if not sheet:
            _, _, source, _, _, categories, _ = _state()
            if not source:
                raise HTTPException(400, "Task Management tags worksheet is missing")
            catalogs._write_tag_catalog_worksheet(spreadsheet_id, title, categories, [], existing_values=[])
        return {"created": sheet is None, "tab_name": title, "sheet_url": catalogs._tag_catalog_sheet_url(spreadsheet_id, title)}


def read(item_id, initial_tags=(), *, tab_name=TAB_NAME):
    spreadsheet_id, sheets, sheet, title, _, categories, records = _state(tab_name)
    if tab_name == "Bot Management" and not sheet:
        raise HTTPException(404, "Bot Management tags worksheet is missing")
    if not sheet:
        categories = catalogs._default_tag_catalog("")
    record = next((item for item in records if item["key"] == f"task:{item_id}"), None)
    selected = list(dict.fromkeys(tag for tags in record["assignments"].values() for tag in tags)) if record else ([] if tab_name == "Bot Management" else list(initial_tags))
    # Keep older task-only tags available until the task is first saved to its sheet.
    known = {tag.casefold() for category in categories for tag in category["tags"]}
    if record:
        selected = [tag for tag in selected if tag.casefold() in known]
    missing = [tag for tag in selected if tag.casefold() not in known]
    if missing:
        legacy = next((category for category in categories if category["name"] == "Existing task tags"), None)
        if legacy:
            legacy["tags"].extend(missing)
        else:
            categories.append({"name": "Existing task tags", "tags": missing})
    return {
        "exists": sheet is not None, "record_exists": record is not None,
        "tab_name": title, "sheet_url": catalogs._tag_catalog_sheet_url(spreadsheet_id, title, sheets) if sheet else "",
        "source_id": "bot-management" if tab_name == "Bot Management" else "task-management", "categories": categories, "selected_tags": selected,
    }


def save(item_id, task_name, categories, selected_tags, previous_names):
    with _lock:
        spreadsheet_id, _, _, title, values, _, records = _state()
        key = f"task:{item_id}"
        renamed = {category["name"]: previous_names[index] for index, category in enumerate(categories)} if len(previous_names) == len(categories) else {}
        allowed = {category["name"]: {tag.casefold() for tag in category["tags"]} for category in categories}
        next_records = []
        for record in records:
            if record["key"] == key:
                continue
            assignments = {}
            for category in categories:
                name = category["name"]
                source = name if name in record["assignments"] else renamed.get(name, name)
                assignments[name] = [tag for tag in record["assignments"].get(source, []) if tag.casefold() in allowed[name]]
            next_records.append({**record, "assignments": assignments})
        selected = {tag.strip().casefold() for tag in selected_tags}
        assignments = {category["name"]: [tag for tag in category["tags"] if tag.casefold() in selected] for category in categories}
        next_records.append({"name": task_name, "key": key, "assignments": assignments})
        catalogs._write_tag_catalog_worksheet(spreadsheet_id, title, categories, next_records, existing_values=values)
        return {"ok": True, **read(item_id)}
