from __future__ import annotations

import logging
import re
from collections import defaultdict
from datetime import date, datetime, timedelta
from hashlib import sha256
from json import dumps
from threading import Lock
from typing import Literal, get_args
from urllib.parse import urlsplit
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from googleapiclient.errors import HttpError
from pydantic import BaseModel, ConfigDict, Field, field_validator

from auth import check_section_access, require_section
from services import item_subtasks, onboarding_setting_work, onboarding_setting_tags
from services.sheets import batch_update, get_spreadsheet_sheets_metadata, read_sheet, read_sheet_formatted_cells, read_sheet_ranges


SPREADSHEET_ID = "1TEfqvx55rOkReXG3aps2fnyDnnftjLzuqSO5Q4AXv4E"
SOURCE_URL = f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit?gid=275642042#gid=275642042"
GROUPS_TAB = "Board Groups"
SETTINGS_TAB = "Settings"
SETTINGS_HEADER = 2
SETTING_ID_COLUMN = "setting id"
RANGES = {
    "People": "A1:Z",
    "Access": "A1:Z",
    "Systems": "A1:K",
    "Roles": "",
    "Offboarding Steps": "A1:E",
    "Lists": "A1:Z",
}
SHEET_EPOCH = date(1899, 12, 30)
SECTION = "onboarding_tracker"
ACCESS_AUDIT_COLUMNS = {"changed by", "changed (pt)"}
ACCESS_LINK_COLUMNS = {"person id", "person", "item id", "item", "state"}
HISTORY_COLUMNS = {
    "who": "who", "person": "person", "item": "item",
    "from_date": "from", "to_date": "to", "detail": "detail",
}
SYSTEM_COLUMNS = {
    "system": "system", "category": "category", "granted_by": "granted by", "backup": "backup",
    "sensitive": "sensitive (y/n)", "shared_login": "shared login (y/n)",
    "how_to_give_access": "how to give access", "how_to_remove_access": "how to remove access",
    "link": "link", "active": "active (y/n)",
}
STEP_COLUMNS = {
    "step": "step", "done_by": "done by",
    "shared_login_only": "only if they had a shared login (y/n)", "active": "active (y/n)",
}
LIST_COLUMNS = {"admins": "admins", "flag": "y/n", "type": "type", "status": "status", "state": "state"}
WORKSHEET_RECORDS = {
    "History": ("item", None),
    "Systems": ("system", ("system id", "S")),
    "Offboarding Steps": ("step", ("step id", "STEP")),
}
MANAGED_WORKSHEETS = {"Access", "Roles", *WORKSHEET_RECORDS}
EDITABLE_WORKSHEETS = {*MANAGED_WORKSHEETS, "Lists"}
AccessState = Literal["To do", "Requested", "Granted", "Not needed", "Removed"]
SystemFlag = Literal["Y", "N"]
router = APIRouter(prefix="/api/operations/onboarding-tracker", tags=["operations"])
_write_lock = Lock()
logger = logging.getLogger(__name__)


class NewGroup(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=80)


class PersonFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=200)
    email: str = Field(default="", max_length=320)
    type: str = Field(max_length=80)
    roles: list[str] = Field(max_length=100)
    start: date | None = None
    manager: str = Field(default="", max_length=200)
    notes: str = Field(default="", max_length=10000)
    group: str = Field(default="", max_length=80)


class NewPerson(PersonFields):
    request_id: UUID
    type: str = Field(min_length=1, max_length=80)
    roles: list[str] = Field(min_length=1, max_length=100)


class EditPerson(PersonFields):
    revision: str = Field(min_length=64, max_length=64)
    status: str = Field(min_length=1)
    end: date | None = None


class WorksheetRowVersion(BaseModel):
    row_index: int = Field(ge=1)
    revision: str = Field(min_length=64, max_length=64)


class PersonVersion(BaseModel):
    revision: str = Field(min_length=64, max_length=64)


class DuplicatePerson(PersonVersion):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=200)
    request_id: UUID


class DuplicateWorksheetRow(WorksheetRowVersion):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=300)
    request_id: UUID


class EditAccessState(WorksheetRowVersion):
    state: AccessState


class EditAccessRow(WorksheetRowVersion):
    changes: dict[int, str]


class NewAccessRow(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    person_id: str = Field(min_length=1)
    item_id: str = Field(min_length=1)
    state: AccessState
    changes: dict[str, str] = Field(default_factory=dict)


class HistoryFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    who: str = Field(default="", max_length=200)
    person: str = Field(default="", max_length=200)
    item: str = Field(default="", max_length=200)
    from_date: date | None = None
    to_date: date | None = None
    detail: str = Field(default="", max_length=10000)


class EditHistoryRow(WorksheetRowVersion, HistoryFields):
    pass


class SystemFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    system: str = Field(default="", min_length=1, max_length=300)
    category: str = Field(default="", max_length=500)
    granted_by: str = Field(default="", max_length=500)
    backup: str = Field(default="", max_length=500)
    sensitive: SystemFlag | None = None
    shared_login: SystemFlag | None = None
    how_to_give_access: str = Field(default="", max_length=50000)
    how_to_remove_access: str = Field(default="", max_length=50000)
    link: str = Field(default="", max_length=50000)
    active: SystemFlag | None = None

    @field_validator("link")
    @classmethod
    def validate_link(cls, value: str) -> str:
        if not value:
            return value
        try:
            url = urlsplit(value)
            if url.scheme in {"http", "https"} and url.hostname and not re.search(r"[\s\\\x00-\x1f\x7f]", value):
                _ = url.port
                return value
        except ValueError:
            pass
        raise ValueError("Enter a valid http:// or https:// URL.")


class NewSystem(SystemFields):
    request_id: UUID
    system: str = Field(min_length=1, max_length=300)
    sensitive: SystemFlag
    shared_login: SystemFlag
    active: SystemFlag


class EditSystem(WorksheetRowVersion, SystemFields):
    pass


class StepFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    step: str = Field(default="", min_length=1, max_length=500)
    done_by: str = Field(default="", max_length=500)
    shared_login_only: SystemFlag | None = None
    active: SystemFlag | None = None


class NewStep(StepFields):
    request_id: UUID
    step: str = Field(min_length=1, max_length=500)
    shared_login_only: SystemFlag
    active: SystemFlag


class EditStep(WorksheetRowVersion, StepFields):
    pass


class ListFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    admins: str = Field(default="", max_length=500)
    flag: SystemFlag | None = None
    type: str = Field(default="", max_length=500)
    status: str = Field(default="", max_length=500)
    state: str = Field(default="", max_length=500)


class EditListRow(WorksheetRowVersion, ListFields):
    pass


class RoleFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    system_id: str | None = Field(default=None, min_length=1, max_length=500)
    system: str | None = Field(default=None, min_length=1, max_length=500)
    flags: dict[str, SystemFlag | None] = Field(default_factory=dict)


class NewRoleRow(RoleFields):
    system_id: str = Field(min_length=1, max_length=500)


class EditRoleRow(WorksheetRowVersion, RoleFields):
    pass


class NewSetting(BaseModel):
    request_id: UUID
    changes: dict[str, str]


class EditSetting(WorksheetRowVersion):
    changes: dict[str, str]


class SettingWorkOps(BaseModel):
    ops: list[dict] = Field(min_length=1, max_length=250)


class SettingTagCategory(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=120)
    tags: list[str] = Field(max_length=200)


class SettingTags(BaseModel):
    categories: list[SettingTagCategory] = Field(max_length=60)
    selected_tags: list[str] = Field(max_length=250)
    previous_category_names: list[str] = Field(default_factory=list, max_length=60)
    revision: str = Field(min_length=64, max_length=64)


def _text(value) -> str:
    return str(value if value is not None else "").strip()


def _columns(rows: list[list]) -> list[str]:
    return [_text(value) for value in rows[0]] if rows else []


def _indexed_records(rows: list[list]):
    headers = [column.casefold() for column in _columns(rows)]
    for index, row in enumerate(rows[1:], start=1):
        if any(_text(cell) for cell in row):
            yield index, dict(zip(headers, row))


def _records(rows: list[list]) -> list[dict]:
    return [row for _, row in _indexed_records(rows)]


def _values(rows: list[dict], key: str) -> list[str]:
    return list(dict.fromkeys(value for row in rows if (value := _text(row.get(key)))))


def _date(value) -> str | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return (SHEET_EPOCH + timedelta(days=int(value))).isoformat()
        except (OverflowError, ValueError):
            return None
    for pattern in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y"):
        try:
            return datetime.strptime(_text(value), pattern).date().isoformat()
        except ValueError:
            continue
    return None


def _range(title: str, cells: str = "") -> str:
    escaped = title.replace("'", "''")
    return f"'{escaped}'!{cells}" if cells else f"'{escaped}'"


def _read_workbook() -> tuple[dict[str, int], dict[str, list[list]]]:
    sheets = get_spreadsheet_sheets_metadata(SPREADSHEET_ID, force_refresh=True)
    ids = {props["title"]: props["sheetId"] for sheet in sheets if (props := sheet.get("properties"))}
    if not ids:
        raise HTTPException(503, "The dashboard could not connect to the onboarding Google Sheet.")
    missing = [title for title in RANGES if title not in ids]
    if missing:
        raise HTTPException(503, f"Missing worksheets in the onboarding Google Sheet: {', '.join(missing)}.")

    ranges = {title: _range(title, cells) for title, cells in RANGES.items()}
    if GROUPS_TAB in ids:
        ranges[GROUPS_TAB] = _range(GROUPS_TAB, "A1:B")
    try:
        values = read_sheet_ranges(SPREADSHEET_ID, list(ranges.values()), value_render_option="UNFORMATTED_VALUE")
    except Exception:
        logger.exception("Could not read the onboarding workbook")
        raise HTTPException(503, "The dashboard could not read the onboarding Google Sheet.") from None
    return ids, {title: values[a1] for title, a1 in ranges.items()}


def _system_info(tables: dict[str, list[list]]) -> dict[str, dict]:
    systems = {
        _text(row["system id"]): {
            "name": _text(row.get("system")),
            "category": _text(row.get("category")),
            "owner": _text(row.get("granted by")),
            "backup": _text(row.get("backup")),
            "sensitive": _text(row.get("sensitive (y/n)")).upper() == "Y",
            "shared": _text(row.get("shared login (y/n)")).upper() == "Y",
            "active": _text(row.get("active (y/n)")).upper() != "N",
        }
        for row in _records(tables["Systems"]) if _text(row.get("system id"))
    }
    for row in _records(tables["Offboarding Steps"]):
        if step_id := _text(row.get("step id")):
            systems[step_id] = {
                "name": _text(row.get("step")), "category": "Offboarding Steps",
                "owner": _text(row.get("done by")), "backup": "", "sensitive": False, "shared": False,
                "active": False,
            }
    return systems


def _person_profile(index: int, row: dict, statuses: dict[str, str], group: str) -> dict:
    status = _text(row.get("status")) or "Unassigned"
    profile = {
        "name": _text(row.get("name")),
        "email": _text(row.get("login email")),
        "type": _text(row.get("type")),
        "roles": [role.strip() for role in re.split(r"[,;|\n]+", _text(row.get("roles"))) if role.strip()],
        "start": _date(row.get("start date")),
        "end": _date(row.get("last day")),
        "status": statuses[status.casefold()],
        "manager": _text(row.get("manager")),
        "notes": _text(row.get("notes")),
        "group": group,
    }
    revision = sha256(dumps(profile, sort_keys=True).encode()).hexdigest()
    sheet_id = _text(row.get("person id"))
    person_id = sheet_id or f"sheet-row:{index}:{revision}"
    return {"id": person_id, "sheet_id": sheet_id, "revision": revision, **profile}


def _board(tables: dict[str, list[list]]) -> dict:
    lists = _records(tables["Lists"])
    people = [(index, row) for index, row in _indexed_records(tables["People"]) if _text(row.get("name"))]
    statuses = {}
    for value in [*_values(lists, "status"), *(_text(row.get("status")) or "Unassigned" for _, row in people)]:
        statuses.setdefault(value.casefold(), value)

    group_rows = _records(tables.get(GROUPS_TAB, []))
    groups = {}
    memberships = {}
    for row in group_rows:
        if name := _text(row.get("group")):
            if person_id := _text(row.get("person id")):
                memberships[person_id] = name.casefold()
            else:
                groups.setdefault(name.casefold(), name)

    systems = _system_info(tables)
    items = defaultdict(list)
    for row in _records(tables["Access"]):
        person_id, item_id = _text(row.get("person id")), _text(row.get("item id"))
        if not person_id or not item_id:
            continue
        system = systems.get(item_id, {})
        items[person_id].append({
            "id": item_id,
            "name": _text(row.get("item")) or system.get("name") or item_id,
            "state": _text(row.get("state")),
            "category": system.get("category") or "Other",
            "owner": system.get("owner", ""),
            "backup": system.get("backup", ""),
            "sensitive": system.get("sensitive", False),
            "shared": system.get("shared", False),
        })

    profiles = []
    for index, row in people:
        person_id = _text(row.get("person id"))
        profile = _person_profile(index, row, statuses, groups.get(memberships.get(person_id), ""))
        profiles.append({**profile, "items": items[person_id]})

    return {
        "people": profiles,
        "statuses": list(statuses.values()),
        "groups": list(groups.values()),
        "roles": [name for name in _columns(tables["Roles"])[2:] if name],
        "types": _values(lists, "type"),
        "source_url": SOURCE_URL,
    }


def _cell(value) -> dict:
    if value is None or value == "":
        return {}
    if isinstance(value, date):
        return {
            "userEnteredValue": {"numberValue": (value - SHEET_EPOCH).days},
            "userEnteredFormat": {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}},
        }
    return {"userEnteredValue": {"stringValue": value}}


def _append(sheet_id: int, rows: list[list]) -> dict:
    return {"appendCells": {
        "sheetId": sheet_id,
        "rows": [{"values": [_cell(value) for value in row]} for row in rows],
        "fields": "userEnteredValue,userEnteredFormat.numberFormat",
    }}


def _ordered_row(table: list[list], values: dict, required: tuple[str, ...]) -> list:
    columns = [column.casefold() for column in _columns(table)]
    missing = [key for key in required if key not in columns]
    if missing:
        raise HTTPException(503, f"The onboarding workbook is missing required columns: {', '.join(missing)}.")
    return [values.get(column) for column in columns]


def _update_fields(sheet_id: int, table: list[list], row_index: int, values: dict) -> list[dict]:
    columns = {name.casefold(): index for index, name in enumerate(_columns(table)) if name}
    indexed_values = {}
    for name, value in values.items():
        if name not in columns:
            raise HTTPException(503, f"The onboarding workbook is missing the {name} column.")
        indexed_values[columns[name]] = value
    return _update_columns(sheet_id, table, row_index, indexed_values)


def _update_columns(sheet_id: int, table: list[list], row_index: int, values: dict[int, date | str | None]) -> list[dict]:
    changes = []
    row = table[row_index]
    for column_index, value in values.items():
        cell = _cell(value)
        changes.append({"updateCells": {
            "start": {"sheetId": sheet_id, "rowIndex": row_index, "columnIndex": column_index},
            "rows": [{"values": [cell]}],
            "fields": "userEnteredValue,userEnteredFormat.numberFormat" if isinstance(value, date) else "userEnteredValue",
        }})
        row.extend([""] * (column_index + 1 - len(row)))
        row[column_index] = value.isoformat() if isinstance(value, date) else _text(value)
    return changes


def _save(changes: list[dict]):
    batch_update(SPREADSHEET_ID, changes, retry_on_error=False)


def _write_error():
    logger.exception("Could not write the onboarding workbook")
    raise HTTPException(502, "The dashboard could not save to the onboarding Google Sheet. Check its editor access and retry.") from None


@router.get("")
def get_tracker(user: dict = Depends(require_section(SECTION))):
    _, tables = _read_workbook()
    return {**_board(tables), "can_edit": check_section_access(user, SECTION, need_edit=True)}


def _worksheet_tabs(*, refresh: bool = False) -> list[dict]:
    sheets = get_spreadsheet_sheets_metadata(SPREADSHEET_ID, force_refresh=refresh)
    if not sheets:
        raise HTTPException(503, "The dashboard could not connect to the onboarding Google Sheet.")

    tabs = []
    keys = {"people"}
    for sheet in sheets:
        props = sheet["properties"]
        if props.get("hidden") or props.get("sheetType", "GRID") != "GRID":
            continue
        title, gid = props["title"], props["sheetId"]
        if title == "How it works" or title.casefold() == onboarding_setting_tags.TAB_NAME.casefold():
            continue
        key = "people" if title == "People" else re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")
        if title != "People" and (not key or key in keys):
            key = f"{key or 'sheet'}_{gid}"
            while key in keys:
                key = f"{key}_{gid}"
        keys.add(key)
        tabs.append({"key": key, "label": title, "gid": gid})
    return sorted(tabs, key=lambda tab: tab["key"] != "people")


@router.get("/worksheets")
def get_worksheet_tabs(user: dict = Depends(require_section(SECTION))):
    return _worksheet_tabs(refresh=True)


def _read_worksheet(gid: int, title: str) -> list[list[str]]:
    try:
        if title == "Systems":
            return _read_system_cells()
        render = "UNFORMATTED_VALUE" if title == "History" else "FORMATTED_VALUE"
        values = read_sheet(SPREADSHEET_ID, _range(title), value_render_option=render)
    except Exception:
        logger.exception("Could not read onboarding worksheet %s", gid)
        raise HTTPException(503, "The dashboard could not read this worksheet.") from None

    rows = [[_text(cell) for cell in row] for row in values]
    if title == "History":
        columns = [name.casefold() for name in _columns(values)]
        for index, name in enumerate(columns):
            if name not in {"from", "to", "when (pt)"}:
                continue
            for raw, row in zip(values[1:], rows[1:]):
                if index >= len(raw):
                    continue
                value = raw[index]
                if name in {"from", "to"}:
                    row[index] = _date(value) or row[index]
                elif isinstance(value, (int, float)) and not isinstance(value, bool):
                    try:
                        wall_time = datetime.combine(SHEET_EPOCH, datetime.min.time()) + timedelta(seconds=round(value * 86400))
                        row[index] = wall_time.strftime("%Y-%m-%d %H:%M:%S")
                    except (OverflowError, ValueError):
                        pass
    return rows


def _read_system_cells() -> list[list[str]]:
    cells = read_sheet_formatted_cells(SPREADSHEET_ID, _range("Systems"))
    if not cells:
        return []
    headers = [_text(cell.get("formattedValue")) for cell in cells[0]]
    link_column = next((index for index, name in enumerate(headers) if name.casefold() == "link"), -1)
    rows = [headers]
    for sheet_row in cells[1:]:
        rows.append([_text((cell.get("hyperlink") if index == link_column else None) or cell.get("formattedValue"))
                     for index, cell in enumerate(sheet_row)])
    for row in rows:
        while row and not row[-1]:
            row.pop()
    while rows and not rows[-1]:
        rows.pop()
    return rows


def _row_revision(headers: list[str], row: list[str]) -> str:
    end = len(row)
    while end and not row[end - 1]:
        end -= 1
    return sha256(dumps([headers, row[:end]]).encode()).hexdigest()


def _worksheet_record_keys(gid: int, title: str, headers: list[str], rows: list[list[str]]) -> list[str | None]:
    columns = [heading.strip().casefold() for heading in headers]
    if title == "History":
        identity_columns = ("when (pt)", "person", "item")
        indices = [columns.index(name) for name in identity_columns] if all(name in columns for name in identity_columns) else []
    else:
        indices = [index for index, name in enumerate(columns) if re.search(r"(^|\s)id$", name)]
    identifiers = [
        tuple(row[index].strip().casefold() if index < len(row) else "" for index in indices) for row in rows
    ]
    id_counts = defaultdict(int)
    for identifier in identifiers:
        id_counts[identifier] += 1
    revisions = [_row_revision(headers, row) for row in rows]
    revision_counts = defaultdict(int)
    for revision in revisions:
        revision_counts[revision] += 1
    result = []
    for revision, identifier in zip(revisions, identifiers):
        if identifier and identifier[0] and id_counts[identifier] == 1:
            digest = sha256(dumps(identifier).encode()).hexdigest()
            result.append(f"record:{gid}:id:{digest}")
        elif revision_counts[revision] == 1:
            result.append(f"record:{gid}:row:{revision}")
        else:
            # Identical rows cannot keep separate saved details when the sheet is reordered.
            result.append(None)
    return result


def _worksheet_data(gid: int, title: str, values: list[list[str]], *, can_edit: bool = False) -> dict:
    if title == SETTINGS_TAB:
        return _settings_data(gid, values, can_edit)
    header_index = 0
    headers = values[header_index] if len(values) > header_index else []
    rows = [(index, row) for index, row in enumerate(values[header_index + 1:], start=header_index + 1) if any(row)]
    records = [row for _, row in rows]
    data = {
        "headers": headers,
        "rows": records,
        "record_keys": _worksheet_record_keys(gid, title, headers, records),
        "source_url": f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit?gid={gid}#gid={gid}",
    }
    if title in EDITABLE_WORKSHEETS:
        data["can_edit"] = can_edit
    if can_edit:
        key = f"{title.lower()}_rows" if title in {"Access", "History"} else "row_versions"
        data[key] = [
            {"row_index": index, "revision": _row_revision(headers, row)} for index, row in rows
        ]
    return data


def _require_worksheet(gid: int, title: str):
    if not any(tab["gid"] == gid and tab["label"] == title for tab in _worksheet_tabs()):
        raise HTTPException(404, f"The {title} worksheet is unavailable.")


def _versioned_row(values: list[list[str]], version: WorksheetRowVersion, label: str) -> list[str]:
    if version.row_index >= len(values) or not any(values[version.row_index]):
        raise HTTPException(409, f"This {label} moved or was removed in the sheet. Reopen the editor after refreshing.")
    row = values[version.row_index]
    if _row_revision(values[0], row) != version.revision:
        raise HTTPException(409, f"This {label} changed in the sheet. Reopen the editor after refreshing.")
    return row


def _row_dimension(gid: int, index: int) -> dict:
    return {"sheetId": gid, "dimension": "ROWS", "startIndex": index, "endIndex": index + 1}


def _delete_row(gid: int, index: int) -> dict:
    return {"deleteDimension": {"range": _row_dimension(gid, index)}}


def _copy_row(gid: int, values: list[list], index: int, updates: dict) -> list[dict]:
    row = values[index]
    destination = {
        "sheetId": gid, "startRowIndex": index, "endRowIndex": index + 1,
        "startColumnIndex": 0, "endColumnIndex": max(len(values[0]), len(row)),
    }
    source = {**destination, "startRowIndex": index + 1, "endRowIndex": index + 2}
    values.insert(index, row.copy())
    return [
        {"insertDimension": {"range": _row_dimension(gid, index), "inheritFromBefore": False}},
        {"copyPaste": {"source": source, "destination": destination, "pasteType": "PASTE_NORMAL"}},
        *_update_fields(gid, values, index, updates),
    ]


def _managed_sheet(gid: int, allowed: set[str]) -> str:
    tab = next((tab for tab in _worksheet_tabs() if tab["gid"] == gid and tab["label"] in allowed), None)
    if tab is None:
        raise HTTPException(404, "This worksheet does not support that action.")
    return tab["label"]


@router.get("/worksheets/{gid}")
def get_worksheet(gid: int, user: dict = Depends(require_section(SECTION))):
    worksheet = next((tab for tab in _worksheet_tabs() if tab["gid"] == gid), None)
    if worksheet is None:
        raise HTTPException(404, "This worksheet is unavailable.")
    title = worksheet["label"]
    can_edit = (title == SETTINGS_TAB or title in EDITABLE_WORKSHEETS) and check_section_access(user, SECTION, need_edit=True)
    return _worksheet_data(gid, title, _read_worksheet(gid, title), can_edit=can_edit)


def _require_tracker_record(key: str, gid: int | None) -> int:
    tab = next((tab for tab in _worksheet_tabs() if (tab["label"] == "People" if gid is None else tab["gid"] == gid)), None)
    if tab is None or tab["label"] == SETTINGS_TAB:
        raise HTTPException(404, "This worksheet is unavailable.")
    sheet_id, title = tab["gid"], tab["label"]
    values = _read_worksheet(sheet_id, title)
    if title == "People":
        matches = sum(_text(row.get("person id")) == key for _, row in _indexed_records(values) if _text(row.get("name")))
        if matches > 1:
            raise HTTPException(409, "The Person ID must be unique before saving record details.")
        exists = matches == 1
    else:
        headers = values[0] if values else []
        rows = [row for row in values[1:] if any(row)]
        exists = key in _worksheet_record_keys(sheet_id, title, headers, rows)
    if not exists:
        raise HTTPException(404, "This record changed or is no longer in the sheet. Refresh the tracker and reopen it.")
    return sheet_id


@router.get("/records/work")
def tracker_record_work(user: dict = Depends(require_section(SECTION)),
                        key: str = Query(min_length=1, max_length=item_subtasks.MAX_KEY), gid: int | None = None):
    sheet_id = _require_tracker_record(key, gid)
    return onboarding_setting_work.read((SPREADSHEET_ID, sheet_id, key))


@router.post("/records/work")
def change_tracker_record_work(payload: SettingWorkOps, user: dict = Depends(require_section(SECTION, need_edit=True)),
                               key: str = Query(min_length=1, max_length=item_subtasks.MAX_KEY), gid: int | None = None):
    if any(op.get("target") not in {"files", "approvals"} or op.get("step_path") for op in payload.ops):
        raise HTTPException(422, "Choose a file or review action.")
    with _write_lock:
        sheet_id = _require_tracker_record(key, gid)
        return onboarding_setting_work.apply((SPREADSHEET_ID, sheet_id, key), payload.ops)


def _tracker_tag_response(details: dict) -> dict:
    return {
        "exists": True, "record_exists": True, "tab_name": "Tags", "source_id": "onboarding",
        "categories": details["tag_categories"], "selected_tags": details["tags"], "revision": details["tag_revision"],
    }


@router.get("/records/tags")
def tracker_record_tags(user: dict = Depends(require_section(SECTION)),
                        key: str = Query(min_length=1, max_length=item_subtasks.MAX_KEY), gid: int | None = None):
    sheet_id = _require_tracker_record(key, gid)
    return _tracker_tag_response(item_subtasks.read_details(f"onboarding:records:{sheet_id}", key))


@router.put("/records/tags")
def save_tracker_record_tags(payload: SettingTags, user: dict = Depends(require_section(SECTION, need_edit=True)),
                             key: str = Query(min_length=1, max_length=item_subtasks.MAX_KEY), gid: int | None = None):
    with _write_lock:
        sheet_id = _require_tracker_record(key, gid)
        details = item_subtasks.save_tag_catalog(
            f"onboarding:records:{sheet_id}", key, [category.model_dump() for category in payload.categories],
            payload.selected_tags, payload.revision, user,
        )
    return _tracker_tag_response(details)


def _setting_headers(values: list[list[str]]) -> list[str]:
    return values[SETTINGS_HEADER] if len(values) > SETTINGS_HEADER else []


def _setting_columns(values: list[list[str]]) -> dict[str, int]:
    fields = {}
    for index, header in enumerate(_setting_headers(values)):
        key = header.casefold()
        if not key or key == SETTING_ID_COLUMN:
            continue
        if key in fields:
            raise HTTPException(503, "Settings column names must be unique before editing.")
        fields[key] = index
    if not fields:
        raise HTTPException(503, "Add the Settings column headers in row 3 before editing.")
    return fields


def _setting_name_column(headers: list[str]) -> int:
    return next((index for index, name in enumerate(headers) if name.casefold() == "setting"),
                next((index for index, name in enumerate(headers) if name and name.casefold() != SETTING_ID_COLUMN), -1))


def _setting_cell(row: list[str], index: int) -> str:
    return row[index] if 0 <= index < len(row) else ""


def _setting_id_index(headers: list[str]) -> int:
    return next((index for index, item in enumerate(headers) if item.casefold() == SETTING_ID_COLUMN), -1)


def _setting_row_identity(headers: list[str], row: list[str]) -> tuple[str, str]:
    identifier = _setting_cell(row, _setting_id_index(headers))
    name = _setting_cell(row, _setting_name_column(headers))
    if not identifier:
        key = name.casefold() or dumps(row)
        identifier = f"SETTING-{sha256(key.encode()).hexdigest()[:32]}"
    return identifier, name or "Setting"


def _setting_row_revision(headers: list[str], row: list[str]) -> str:
    id_column = _setting_id_index(headers)
    visible = [cell for index, cell in enumerate(headers) if index != id_column]
    while visible and not visible[-1]:
        visible.pop()
    return _row_revision(visible, [cell for index, cell in enumerate(row) if index != id_column])


def _settings_data(gid: int, values: list[list[str]], can_edit: bool) -> dict:
    headers = _setting_headers(values)
    id_column = _setting_id_index(headers)
    records = [(index, row) for index, row in enumerate(values[SETTINGS_HEADER + 1:], start=SETTINGS_HEADER + 1)
               if any(cell for column, cell in enumerate(row) if column != id_column)]
    data = {
        "headers": [label for index, label in enumerate(headers) if index != id_column],
        "rows": [[cell for index, cell in enumerate(row) if index != id_column] for _, row in records],
        "setting_ids": [_setting_row_identity(headers, row)[0] for _, row in records],
        "source_url": f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit?gid={gid}#gid={gid}",
        "can_edit": can_edit,
    }
    if can_edit:
        data["row_versions"] = [{"row_index": index, "revision": _setting_row_revision(headers, row)} for index, row in records]
    return data


def _setting_id_column(gid: int, values: list[list[str]]) -> tuple[int, list[dict]]:
    index = _setting_id_index(_setting_headers(values))
    if index >= 0:
        return index, []
    index = max(map(len, values))
    grids = get_spreadsheet_sheets_metadata(SPREADSHEET_ID)
    props = next((sheet["properties"] for sheet in grids if sheet.get("properties", {}).get("sheetId") == gid), {})
    width = props.get("gridProperties", {}).get("columnCount", index)
    changes = []
    if index >= width:
        changes.append({"appendDimension": {"sheetId": gid, "dimension": "COLUMNS", "length": index + 1 - width}})
    changes.extend(_update_columns(gid, values, SETTINGS_HEADER, {index: "Setting ID"}))
    changes.append({"updateDimensionProperties": {
        "range": {"sheetId": gid, "dimension": "COLUMNS", "startIndex": index, "endIndex": index + 1},
        "properties": {"hiddenByUser": True}, "fields": "hiddenByUser",
    }})
    return index, changes


def _setting_changes(columns: dict[str, int], changes: dict[str, str]) -> dict[int, str]:
    requested = {key.strip().casefold(): _text(value) for key, value in changes.items()}
    if requested.keys() - columns.keys() or len(requested) != len(changes) or any(len(value) > 50000 for value in requested.values()):
        raise HTTPException(422, "Choose editable Settings columns and keep each field within the sheet's character limit.")
    return {columns[key]: value for key, value in requested.items()}


def _unique_setting_name(values: list[list[str]], column: int, name: str, edited_index: int = -1):
    if not name:
        raise HTTPException(422, "Enter a setting name.")
    if any(index != edited_index and _setting_cell(row, column).casefold() == name.casefold()
           for index, row in enumerate(values[SETTINGS_HEADER + 1:], SETTINGS_HEADER + 1)):
        raise HTTPException(409, "A setting with this name already exists.")


@router.post("/worksheets/{gid}/setting-row")
def add_setting(gid: int, payload: NewSetting, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, SETTINGS_TAB)
        values = _read_worksheet(gid, SETTINGS_TAB)
        headers = _setting_headers(values)
        setting_id = f"SETTING-{payload.request_id}"
        id_column = _setting_id_index(headers)
        if any(_setting_cell(row, id_column) == setting_id for row in values[SETTINGS_HEADER + 1:]):
            return _settings_data(gid, values, True)
        fields = _setting_changes(_setting_columns(values), payload.changes)
        name_column = _setting_name_column(headers)
        _unique_setting_name(values, name_column, fields.get(name_column, ""))
        id_column, requests = _setting_id_column(gid, values)
        row = [fields.get(column, "") for column in range(len(_setting_headers(values)))]
        row[id_column] = setting_id
        try:
            _save([*requests, _append(gid, [row])])
        except Exception:
            _write_error()
        values.append(row)
        return _settings_data(gid, values, True)


@router.patch("/worksheets/{gid}/setting-row")
def edit_setting(gid: int, payload: EditSetting, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, SETTINGS_TAB)
        values = _read_worksheet(gid, SETTINGS_TAB)
        headers = _setting_headers(values)
        index = payload.row_index
        if index <= SETTINGS_HEADER or index >= len(values) or not any(values[index]) or _setting_row_revision(headers, values[index]) != payload.revision:
            raise HTTPException(409, "This setting changed in the sheet. Refresh it before editing.")
        row = values[index]
        fields = {column: value for column, value in _setting_changes(_setting_columns(values), payload.changes).items()
                  if value != _setting_cell(row, column)}
        if fields:
            name_column = _setting_name_column(headers)
            if name_column in fields:
                _unique_setting_name(values, name_column, fields[name_column], index)
            key, _ = _setting_row_identity(headers, row)
            if not _setting_cell(row, _setting_id_index(headers)):
                if sum(_setting_row_identity(headers, current)[0] == key for current in values[SETTINGS_HEADER + 1:]) > 1:
                    key = f"SETTING-{uuid4()}"
                id_column, requests = _setting_id_column(gid, values)
                fields[id_column] = key
            else:
                requests = []
            requests.extend(_update_columns(gid, values, index, fields))
            try:
                _save(requests)
            except Exception:
                _write_error()
        return _settings_data(gid, values, True)


def _require_setting(gid: int, setting_id: str, *, persist_id: bool = False) -> str:
    _require_worksheet(gid, SETTINGS_TAB)
    values = _read_worksheet(gid, SETTINGS_TAB)
    headers = _setting_headers(values)
    records = [(index, row, name) for index, row in enumerate(values[SETTINGS_HEADER + 1:], SETTINGS_HEADER + 1) if any(row)
               for key, name in [_setting_row_identity(headers, row)] if key == setting_id]
    if not records:
        raise HTTPException(404, "This setting is no longer in the sheet.")
    if len(records) != 1:
        raise HTTPException(409, "This setting has a duplicate name or ID in the sheet.")
    index, row, name = records[0]
    if persist_id and not _setting_cell(row, _setting_id_index(headers)):
        column, requests = _setting_id_column(gid, values)
        requests.extend(_update_columns(gid, values, index, {column: setting_id}))
        try:
            _save(requests)
        except Exception:
            _write_error()
    return name


@router.get("/worksheets/{gid}/settings/{setting_id}/work")
def get_setting_work(gid: int, setting_id: str, user: dict = Depends(require_section(SECTION))):
    _require_setting(gid, setting_id)
    return onboarding_setting_work.read((SPREADSHEET_ID, gid, setting_id))


@router.post("/worksheets/{gid}/settings/{setting_id}/work")
def change_setting_work(gid: int, setting_id: str, payload: SettingWorkOps, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_setting(gid, setting_id, persist_id=True)
    return onboarding_setting_work.apply((SPREADSHEET_ID, gid, setting_id), payload.ops)


@router.get("/worksheets/{gid}/settings/{setting_id}/tags")
def get_setting_tags(gid: int, setting_id: str, user: dict = Depends(require_section(SECTION))):
    _require_setting(gid, setting_id)
    return onboarding_setting_tags.read(SPREADSHEET_ID, setting_id)


@router.put("/worksheets/{gid}/settings/{setting_id}/tags")
def change_setting_tags(gid: int, setting_id: str, payload: SettingTags, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        name = _require_setting(gid, setting_id, persist_id=True)
        try:
            return onboarding_setting_tags.save(SPREADSHEET_ID, setting_id, name, payload)
        except HTTPException:
            raise
        except Exception:
            _write_error()


def _system_values(payload: SystemFields, *, partial: bool = False) -> dict[str, str]:
    fields = payload.model_dump(exclude_unset=partial, exclude_none=True)
    return {column: fields[field] for field, column in SYSTEM_COLUMNS.items() if field in fields}


def _write_link(request: dict, cell: dict, link: str):
    request["fields"] += ",userEnteredFormat.textFormat.link"
    if link:
        cell["userEnteredFormat"] = {"textFormat": {"link": {"uri": link}}}


@router.post("/worksheets/{gid}/system-row")
def add_system(gid: int, payload: NewSystem, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, "Systems")
        values = _read_worksheet(gid, "Systems")
        system_id = f"S-{payload.request_id}"
        if any(row.get("system id") == system_id for row in _records(values)):
            return _worksheet_data(gid, "Systems", values, can_edit=True)

        fields = {**_system_values(payload), "system id": system_id}
        row = _ordered_row(values, fields, ("system id", *SYSTEM_COLUMNS.values()))
        change = _append(gid, [row])
        link_index = [column.casefold() for column in _columns(values)].index("link")
        append = change["appendCells"]
        _write_link(append, append["rows"][0]["values"][link_index], fields["link"])
        try:
            _save([change])
        except Exception:
            _write_error()
        values.append([_text(value) for value in row])
        return _worksheet_data(gid, "Systems", values, can_edit=True)


@router.patch("/worksheets/{gid}/system-row")
def edit_system(gid: int, payload: EditSystem, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, "Systems")
        values = _read_worksheet(gid, "Systems")
        row = _versioned_row(values, payload, "system")
        current = dict(zip((column.casefold() for column in _columns(values)), row))
        updates = {field: value for field, value in _system_values(payload, partial=True).items()
                   if value != current.get(field, "")}
        link = updates.pop("link", None)
        changes = _update_fields(gid, values, payload.row_index, updates)
        if link is not None:
            link_change, = _update_fields(gid, values, payload.row_index, {"link": link})
            update = link_change["updateCells"]
            _write_link(update, update["rows"][0]["values"][0], link)
            changes.append(link_change)
        if changes:
            try:
                _save(changes)
            except Exception:
                _write_error()
        return _worksheet_data(gid, "Systems", values, can_edit=True)


@router.post("/worksheets/{gid}/step-row")
def add_step_row(gid: int, payload: NewStep, user: dict = Depends(require_section(SECTION, need_edit=True))):
    title = "Offboarding Steps"
    with _write_lock:
        _require_worksheet(gid, title)
        values = _read_worksheet(gid, title)
        step_id = f"STEP-{payload.request_id}"
        if any(row.get("step id") == step_id for row in _records(values)):
            return _worksheet_data(gid, title, values, can_edit=True)
        fields = {"step id": step_id, **{column: getattr(payload, key) for key, column in STEP_COLUMNS.items()}}
        row = _ordered_row(values, fields, ("step id", *STEP_COLUMNS.values()))
        try:
            _save([_append(gid, [row])])
        except Exception:
            _write_error()
        values.append([_text(value) for value in row])
        return _worksheet_data(gid, title, values, can_edit=True)


@router.patch("/worksheets/{gid}/step-row")
def edit_step_row(gid: int, payload: EditStep, user: dict = Depends(require_section(SECTION, need_edit=True))):
    title = "Offboarding Steps"
    with _write_lock:
        _require_worksheet(gid, title)
        values = _read_worksheet(gid, title)
        row = _versioned_row(values, payload, "offboarding step")
        current = dict(zip((column.casefold() for column in _columns(values)), row))
        requested = payload.model_dump(exclude_unset=True, exclude_none=True)
        fields = {column: requested[key] for key, column in STEP_COLUMNS.items()
                  if key in requested and requested[key] != current.get(column, "")}
        if fields:
            changes = _update_fields(gid, values, payload.row_index, fields)
            try:
                _save(changes)
            except Exception:
                _write_error()
        return _worksheet_data(gid, title, values, can_edit=True)


@router.post("/worksheets/{gid}/list-row")
def add_list_row(gid: int, payload: ListFields, user: dict = Depends(require_section(SECTION, need_edit=True))):
    title = "Lists"
    fields = {column: _text(getattr(payload, key)) for key, column in LIST_COLUMNS.items()}
    if not any(fields.values()):
        raise HTTPException(422, "Enter at least one Lists value.")
    with _write_lock:
        _require_worksheet(gid, title)
        values = _read_worksheet(gid, title)
        row = _ordered_row(values, fields, tuple(LIST_COLUMNS.values()))
        if not any(all(existing.get(column, "") == value for column, value in fields.items()) for existing in _records(values)):
            try:
                _save([_append(gid, [row])])
            except Exception:
                _write_error()
            values.append([_text(value) for value in row])
        return _worksheet_data(gid, title, values, can_edit=True)


@router.patch("/worksheets/{gid}/list-row")
def edit_list_row(gid: int, payload: EditListRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    title = "Lists"
    with _write_lock:
        _require_worksheet(gid, title)
        values = _read_worksheet(gid, title)
        row = _versioned_row(values, payload, "Lists entry")
        current = dict(zip((column.casefold() for column in _columns(values)), row))
        requested = payload.model_dump(exclude_unset=True)
        updates = {column: value for key, column in LIST_COLUMNS.items()
                   if key in requested and (value := _text(requested[key])) != current.get(column, "")}
        if updates:
            changes = _update_fields(gid, values, payload.row_index, updates)
            try:
                _save(changes)
            except Exception:
                _write_error()
        return _worksheet_data(gid, title, values, can_edit=True)


def _role_columns(values: list[list]) -> list[str]:
    columns = [header.casefold() for header in _columns(values)]
    roles = [header for header in columns[2:] if header]
    if columns[:2] != ["system id", "system"] or len(set(roles)) != len(roles) or {"system id", "system"}.intersection(roles):
        raise HTTPException(503, "The Roles worksheet needs System ID and System followed by unique role names.")
    return roles


def _role_systems() -> dict[str, str]:
    try:
        values = read_sheet(SPREADSHEET_ID, _range("Systems", RANGES["Systems"]), value_render_option="UNFORMATTED_VALUE")
    except Exception:
        logger.exception("Could not read Systems for the Roles worksheet")
        raise HTTPException(503, "The dashboard could not read the systems for Roles.") from None
    return {
        system_id: _text(row.get("system")) or system_id
        for row in _records(values) if (system_id := _text(row.get("system id")))
    }


def _role_flags(roles: list[str], flags: dict[str, SystemFlag | None]) -> dict[str, str]:
    canonical = {name.strip().casefold(): value or "" for name, value in flags.items()}
    if canonical.keys() - set(roles) or len(canonical) != len(flags):
        raise HTTPException(422, "Choose flags from the Roles worksheet.")
    return canonical


def _assigned_role_system(system_id: str) -> str:
    name = _role_systems().get(system_id)
    if name is None:
        raise HTTPException(422, "Choose a System ID listed on the Systems worksheet.")
    return name


@router.get("/worksheets/{gid}/role-options")
def get_role_options(gid: int, user: dict = Depends(require_section(SECTION, need_edit=True))):
    _require_worksheet(gid, "Roles")
    return [{"id": system_id, "name": name} for system_id, name in _role_systems().items()]


@router.post("/worksheets/{gid}/role-row")
def add_role_row(gid: int, payload: NewRoleRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, "Roles")
        values = _read_worksheet(gid, "Roles")
        roles = _role_columns(values)
        flags = _role_flags(roles, payload.flags)
        name = _assigned_role_system(payload.system_id)
        fields = {"system id": payload.system_id, "system": payload.system or name,
                  **{role: flags.get(role, "N") for role in roles}}
        matches = [row for row in _records(values) if row.get("system id") == payload.system_id]
        if matches:
            if len(matches) == 1 and all(_text(matches[0].get(column)) == value for column, value in fields.items()):
                return _worksheet_data(gid, "Roles", values, can_edit=True)
            raise HTTPException(409, "This system already has a Roles row. Open that row to edit it.")
        row = _ordered_row(values, fields, ("system id", "system"))
        try:
            _save([_append(gid, [row])])
        except Exception:
            _write_error()
        values.append([_text(value) for value in row])
        return _worksheet_data(gid, "Roles", values, can_edit=True)


@router.patch("/worksheets/{gid}/role-row")
def edit_role_row(gid: int, payload: EditRoleRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, "Roles")
        values = _read_worksheet(gid, "Roles")
        row = _versioned_row(values, payload, "Roles entry")
        roles = _role_columns(values)
        current = dict(zip((column.casefold() for column in _columns(values)), row))
        requested = _role_flags(roles, payload.flags)
        if payload.system_id is not None and payload.system_id != current.get("system id"):
            name = _assigned_role_system(payload.system_id)
            if any(record.get("system id") == payload.system_id for record in _records(values)):
                raise HTTPException(409, "This system already has a Roles row. Choose another system.")
            requested.update({"system id": payload.system_id, "system": payload.system or name})
        elif payload.system is not None:
            requested["system"] = payload.system
        fields = {column: value for column, value in requested.items() if value != current.get(column, "")}
        if fields:
            changes = _update_fields(gid, values, payload.row_index, fields)
            try:
                _save(changes)
            except Exception:
                _write_error()
        return _worksheet_data(gid, "Roles", values, can_edit=True)


@router.post("/worksheets/{gid}/duplicate-row")
def duplicate_worksheet_row(gid: int, payload: DuplicateWorksheetRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        title = _managed_sheet(gid, set(WORKSHEET_RECORDS))
        values = _read_worksheet(gid, title)
        name_column, identity = WORKSHEET_RECORDS[title]
        updates = {name_column: payload.name}
        if identity:
            id_column, prefix = identity
            new_id = f"{prefix}-{payload.request_id}"
            if any(row.get(id_column) == new_id for row in _records(values)):
                return _worksheet_data(gid, title, values, can_edit=True)
            updates[id_column] = new_id
        else:
            updates["when (pt)"] = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M:%S")

        _versioned_row(values, payload, "entry")
        changes = _copy_row(gid, values, payload.row_index, updates)
        try:
            _save(changes)
        except Exception:
            _write_error()
        return _worksheet_data(gid, title, values, can_edit=True)


@router.delete("/worksheets/{gid}/record")
def delete_worksheet_row(gid: int, payload: WorksheetRowVersion, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        title = _managed_sheet(gid, MANAGED_WORKSHEETS)
        values = _read_worksheet(gid, title)
        row = _versioned_row(values, payload, "entry")
        if title in {"Systems", "Offboarding Steps"}:
            id_column = WORKSHEET_RECORDS[title][1][0]
            record_id = dict(zip((column.casefold() for column in _columns(values)), row)).get(id_column)
            if record_id:
                _, tables = _read_workbook()
                used_by_access = any(_text(record.get("item id")) == record_id for record in _records(tables["Access"]))
                used_by_roles = title == "Systems" and any(_text(record.get("system id")) == record_id for record in _records(tables["Roles"]))
                if used_by_access or used_by_roles:
                    raise HTTPException(409, "This item is used by Access or Roles. Remove its references before deleting it.")
        try:
            _save([_delete_row(gid, payload.row_index)])
        except Exception:
            _write_error()
        values.pop(payload.row_index)
        return _worksheet_data(gid, title, values, can_edit=True)


@router.patch("/worksheets/{gid}/access-state")
def edit_access_state(gid: int, payload: EditAccessState, user: dict = Depends(require_section(SECTION, need_edit=True))):
    return _edit_access(gid, payload, user)


@router.patch("/worksheets/{gid}/access-row")
def edit_access_row(gid: int, payload: EditAccessRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    return _edit_access(gid, payload, user)


def _edit_access(gid: int, payload: EditAccessRow | EditAccessState, user: dict) -> dict:
    with _write_lock:
        _require_worksheet(gid, "Access")
        values = _read_worksheet(gid, "Access")
        row = _versioned_row(values, payload, "access entry")

        headers = [column.casefold() for column in _columns(values)]
        if isinstance(payload, EditAccessState):
            if "state" not in headers:
                raise HTTPException(503, "The Access worksheet is missing the State column.")
            requested = {headers.index("state"): payload.state}
        else:
            requested = payload.changes

        updates = {}
        for column, raw in requested.items():
            if not 0 <= column < len(headers) or not headers[column] or headers[column] in ACCESS_AUDIT_COLUMNS:
                raise HTTPException(422, "Choose editable columns from the Access worksheet.")
            value = _text(raw)
            current = row[column] if column < len(row) else ""
            if headers[column] == "state":
                if value.casefold() == current.casefold():
                    continue
                if value not in get_args(AccessState):
                    raise HTTPException(422, "Choose a valid Access state.")
            if value != current:
                updates[column] = value
        if not updates:
            return _worksheet_data(gid, "Access", values, can_edit=True)

        if "changed by" in headers:
            updates[headers.index("changed by")] = _text(user.get("name") or user.get("username"))
        if "changed (pt)" in headers:
            updates[headers.index("changed (pt)")] = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M:%S")
        changes = _update_columns(gid, values, payload.row_index, updates)
        try:
            _save(changes)
        except Exception:
            _write_error()
        return _worksheet_data(gid, "Access", values, can_edit=True)


def _access_choices(tables: dict[str, list[list]]) -> tuple[dict[str, str], dict[str, str]]:
    people = {
        person_id: name for row in _records(tables["People"])
        if (person_id := _text(row.get("person id"))) and (name := _text(row.get("name")))
    }
    items = {item_id: system["name"] for item_id, system in _system_info(tables).items() if system["name"]}
    return people, items


@router.get("/worksheets/{gid}/access-options")
def get_access_options(gid: int, user: dict = Depends(require_section(SECTION, need_edit=True))):
    _require_worksheet(gid, "Access")
    _, tables = _read_workbook()
    people, items = _access_choices(tables)
    return {
        "people": [{"value": key, "label": value} for key, value in people.items()],
        "items": [{"value": key, "label": value} for key, value in items.items()],
    }


@router.post("/worksheets/{gid}/access-row")
def add_access_row(gid: int, payload: NewAccessRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, "Access")
        _, tables = _read_workbook()
        people, items = _access_choices(tables)
        if payload.person_id not in people or payload.item_id not in items:
            raise HTTPException(422, "Select a person and an item listed in the onboarding Google Sheet.")

        values = _read_worksheet(gid, "Access")
        headers = {column.casefold() for column in _columns(values) if column}
        editable = headers - ACCESS_AUDIT_COLUMNS - ACCESS_LINK_COLUMNS
        if payload.changes.keys() - editable:
            raise HTTPException(422, "Choose editable columns from the Access worksheet.")
        fields = {
            **{name: _text(value) for name, value in payload.changes.items()},
            "person id": payload.person_id, "person": people[payload.person_id],
            "item id": payload.item_id, "item": items[payload.item_id], "state": payload.state,
            "changed by": _text(user.get("name") or user.get("username")),
            "changed (pt)": datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M:%S"),
        }
        row = _ordered_row(values, fields, tuple(sorted(ACCESS_LINK_COLUMNS)))
        for existing in _records(values):
            if existing.get("person id") != payload.person_id or existing.get("item id") != payload.item_id:
                continue
            if existing.get("state") == payload.state and all(_text(existing.get(name)) == fields[name] for name in payload.changes):
                return _worksheet_data(gid, "Access", values, can_edit=True)
            raise HTTPException(409, "This person already has an entry for this item. Open the existing entry to edit it.")
        try:
            _save([_append(gid, [row])])
        except Exception:
            _write_error()
        values.append([_text(value) for value in row])
        return _worksheet_data(gid, "Access", values, can_edit=True)


def _check_history_dates(start: date | str | None, end: date | str | None):
    first = start.isoformat() if isinstance(start, date) else _date(start)
    last = end.isoformat() if isinstance(end, date) else _date(end)
    if first and last and first > last:
        raise HTTPException(422, "From must be on or before To.")


@router.post("/worksheets/{gid}/history-row")
def add_history_row(gid: int, payload: HistoryFields, user: dict = Depends(require_section(SECTION, need_edit=True))):
    _check_history_dates(payload.from_date, payload.to_date)
    fields = {column: getattr(payload, field) for field, column in HISTORY_COLUMNS.items()}
    if not any(fields.values()):
        raise HTTPException(422, "Enter at least one History field.")
    fields["when (pt)"] = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M:%S")
    with _write_lock:
        _require_worksheet(gid, "History")
        values = _read_worksheet(gid, "History")
        row = _ordered_row(values, fields, ("when (pt)", *HISTORY_COLUMNS.values()))
        try:
            _save([_append(gid, [row])])
        except Exception:
            _write_error()
        values.append([value.isoformat() if isinstance(value, date) else _text(value) for value in row])
        return _worksheet_data(gid, "History", values, can_edit=True)


@router.patch("/worksheets/{gid}/history-row")
def edit_history_row(gid: int, payload: EditHistoryRow, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        _require_worksheet(gid, "History")
        values = _read_worksheet(gid, "History")
        row = _versioned_row(values, payload, "History entry")
        current = dict(zip((name.casefold() for name in _columns(values)), row))
        fields = {
            column: getattr(payload, field) for field, column in HISTORY_COLUMNS.items()
            if field in payload.model_fields_set
        }
        updates = {
            column: value for column, value in fields.items()
            if (value.isoformat() if isinstance(value, date) else _text(value)) != current.get(column, "")
        }
        if "from" in updates or "to" in updates:
            _check_history_dates(updates.get("from", current.get("from")), updates.get("to", current.get("to")))
        if updates:
            changes = _update_fields(gid, values, payload.row_index, updates)
            try:
                _save(changes)
            except Exception:
                _write_error()
        return _worksheet_data(gid, "History", values, can_edit=True)


@router.post("/groups")
def add_group(payload: NewGroup, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        ids, tables = _read_workbook()
        board = _board(tables)
        key = payload.name.casefold()
        if key in {"all people", "needs work", "former", *(status.casefold() for status in board["statuses"])}:
            raise HTTPException(409, "Choose a name different from the status filters.")
        existing = next((group for group in board["groups"] if group.casefold() == key), None)
        if existing:
            return {"name": existing}
        try:
            if GROUPS_TAB in ids:
                if _columns(tables[GROUPS_TAB])[:2] != ["Group", "Person ID"]:
                    raise HTTPException(503, "The Board Groups worksheet must start with Group and Person ID columns.")
                _save([_append(ids[GROUPS_TAB], [[payload.name, ""]])])
            else:
                sheet_id = next(number for number in range(10000, 10100) if number not in ids.values())
                _save([
                    {"addSheet": {"properties": {"sheetId": sheet_id, "title": GROUPS_TAB}}},
                    _append(sheet_id, [["Group", "Person ID"], [payload.name, ""]]),
                ])
        except HTTPException:
            raise
        except HttpError as error:
            if GROUPS_TAB not in ids and error.resp.status == 400:
                # Another worker may have created the groups tab before this batch.
                new_ids, new_tables = _read_workbook()
                if GROUPS_TAB in new_ids and _columns(new_tables[GROUPS_TAB])[:2] == ["Group", "Person ID"]:
                    saved = next((group for group in _board(new_tables)["groups"] if group.casefold() == key), None)
                    if saved:
                        return {"name": saved}
                    try:
                        _save([_append(new_ids[GROUPS_TAB], [[payload.name, ""]])])
                        return {"name": payload.name}
                    except Exception:
                        _write_error()
            _write_error()
        except Exception:
            _write_error()
        return {"name": payload.name}


def _new_access_rows(tables: dict, roles: list[str], person_id: str, name: str, state: str, actor: str, timestamp: str) -> list[list]:
    systems = _system_info(tables)
    role_keys = [role.casefold() for role in roles]
    item_ids = dict.fromkeys(
        item_id for row in _records(tables["Roles"]) if (item_id := _text(row.get("system id")))
        and systems.get(item_id, {}).get("active")
        and any(_text(row.get(role)).upper() == "Y" for role in role_keys)
    )
    return [_ordered_row(tables["Access"], {
        "person id": person_id, "person": name, "item id": item_id,
        "item": systems[item_id]["name"], "state": state,
        "changed by": actor, "changed (pt)": timestamp,
    }, ("person id", "person", "item id", "item", "state")) for item_id in item_ids]


@router.post("/people")
def add_person(payload: NewPerson, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        ids, tables = _read_workbook()
        board = _board(tables)
        person_id = f"P-{payload.request_id}"
        existing = next((person for person in board["people"] if person["id"] == person_id), None)
        if existing:
            return existing
        roles = list(dict.fromkeys(role.strip() for role in payload.roles if role.strip()))
        if not roles or any(role not in board["roles"] for role in roles):
            raise HTTPException(422, "Select roles listed in the onboarding Google Sheet.")
        if payload.type not in board["types"]:
            raise HTTPException(422, "Select a person type listed in the onboarding Google Sheet.")
        if payload.group and payload.group not in board["groups"]:
            raise HTTPException(422, "Select a group that still exists.")
        status = next((value for value in board["statuses"] if value.casefold() == "onboarding"), None)
        state = next((value for value in _values(_records(tables["Lists"]), "state") if value.casefold() == "to do"), None)
        if not status or not state:
            raise HTTPException(503, "Add Onboarding and To do to the status and state columns on the Lists worksheet.")

        actor = _text(user.get("name") or user.get("username"))
        timestamp = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M:%S")
        person_row = _ordered_row(tables["People"], {
            "person id": person_id, "name": payload.name, "login email": payload.email,
            "type": payload.type, "roles": ", ".join(roles), "start date": payload.start,
            "status": status, "manager": payload.manager, "notes": payload.notes,
            "created by": actor, "created (pt)": timestamp,
        }, ("person id", "name", "login email", "type", "roles", "start date", "status", "manager", "notes"))
        access_rows = _new_access_rows(tables, roles, person_id, payload.name, state, actor, timestamp)

        changes = [_append(ids["People"], [person_row])]
        if access_rows:
            changes.append(_append(ids["Access"], access_rows))
        if payload.group:
            changes.append(_append(ids[GROUPS_TAB], [[payload.group, person_id]]))
        try:
            _save(changes)
        except Exception:
            _write_error()

        tables["People"].append([value.isoformat() if isinstance(value, date) else value for value in person_row])
        tables["Access"].extend(access_rows)
        if payload.group:
            tables[GROUPS_TAB].append([payload.group, person_id])
        return next(person for person in _board(tables)["people"] if person["id"] == person_id)


def _person_row(tables: dict, person_id: str, revision: str) -> tuple[int, dict]:
    return next(
        (index, row) for index, row in _indexed_records(tables["People"])
        if _text(row.get("name")) and (_text(row.get("person id")) or f"sheet-row:{index}:{revision}") == person_id
    )


@router.post("/people/duplicate/{person_id:path}")
def duplicate_person(person_id: str, payload: DuplicatePerson, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        ids, tables = _read_workbook()
        board = _board(tables)
        new_id = f"P-{payload.request_id}"
        existing = next((person for person in board["people"] if person["id"] == new_id), None)
        if existing:
            return existing
        matches = [person for person in board["people"] if person["id"] == person_id]
        if len(matches) != 1 or matches[0]["revision"] != payload.revision:
            raise HTTPException(409, "This person changed in the sheet or has a duplicate ID. Refresh before duplicating.")

        person = matches[0]
        index, _ = _person_row(tables, person_id, payload.revision)
        actor = _text(user.get("name") or user.get("username"))
        timestamp = datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M:%S")
        status = next((value for value in board["statuses"] if value.casefold() == "onboarding"), person["status"])
        state = next((value for value in _values(_records(tables["Lists"]), "state") if value.casefold() == "to do"), "To do")
        headers = {column.casefold() for column in _columns(tables["People"])}
        reset_fields = {"login email": None, "last day": None, "created by": actor, "created (pt)": timestamp}
        changes = _copy_row(ids["People"], tables["People"], index, {
            "person id": new_id, "name": payload.name, "status": status,
            **{column: value for column, value in reset_fields.items() if column in headers},
        })
        access_rows = _new_access_rows(tables, person["roles"], new_id, payload.name, state, actor, timestamp)
        if access_rows:
            changes.append(_append(ids["Access"], access_rows))
            tables["Access"].extend(access_rows)
        if person["group"]:
            membership = [person["group"], new_id]
            changes.append(_append(ids[GROUPS_TAB], [membership]))
            tables[GROUPS_TAB].append(membership)
        try:
            _save(changes)
        except Exception:
            _write_error()
        return next(person for person in _board(tables)["people"] if person["id"] == new_id)


@router.delete("/people/{person_id:path}")
def delete_person(person_id: str, payload: PersonVersion, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        ids, tables = _read_workbook()
        matches = [person for person in _board(tables)["people"] if person["id"] == person_id]
        if len(matches) != 1 or matches[0]["revision"] != payload.revision:
            raise HTTPException(409, "This person changed, moved, or has a duplicate ID in the sheet. Refresh the tracker before deleting.")
        row_index, raw = _person_row(tables, person_id, payload.revision)
        changes = [_delete_row(ids["People"], row_index)]
        if _text(raw.get("person id")):
            for title in ("Access", GROUPS_TAB):
                linked = [index for index, row in _indexed_records(tables.get(title, [])) if _text(row.get("person id")) == person_id]
                changes.extend(_delete_row(ids[title], index) for index in reversed(linked))
        try:
            _save(changes)
        except Exception:
            _write_error()
        return {"id": person_id}


@router.patch("/people/{person_id:path}")
def edit_person(person_id: str, payload: EditPerson, user: dict = Depends(require_section(SECTION, need_edit=True))):
    with _write_lock:
        ids, tables = _read_workbook()
        board = _board(tables)
        matches = [person for person in board["people"] if person["id"] == person_id]
        if not matches:
            raise HTTPException(404, "This person could not be found. Refresh the tracker and reopen their details.")
        if len(matches) > 1:
            raise HTTPException(409, "This Person ID appears on multiple rows. Give each person a unique ID in the sheet first.")
        person = matches[0]
        if person["revision"] != payload.revision:
            raise HTTPException(409, "This person was updated in the sheet. Reopen the editor to load the latest values.")

        if payload.type != person["type"] and payload.type not in board["types"]:
            raise HTTPException(422, "Select a person type listed in the onboarding Google Sheet.")
        if payload.status not in board["statuses"]:
            raise HTTPException(422, "Select a status listed in the onboarding Google Sheet.")
        if payload.group and payload.group not in board["groups"]:
            raise HTTPException(422, "Select a group that still exists.")
        roles = person["roles"]
        if payload.roles != roles:
            roles = list(dict.fromkeys(role.strip() for role in payload.roles if role.strip()))
            if any(role not in board["roles"] and role not in person["roles"] for role in roles):
                raise HTTPException(422, "Select roles listed in the onboarding Google Sheet.")

        values = payload.model_dump(mode="json", exclude={"revision"})
        values["roles"] = roles
        fields = {
            "name": ("name", payload.name),
            "email": ("login email", payload.email),
            "type": ("type", payload.type),
            "roles": ("roles", ", ".join(roles)),
            "start": ("start date", payload.start),
            "end": ("last day", payload.end),
            "status": ("status", payload.status),
            "manager": ("manager", payload.manager),
            "notes": ("notes", payload.notes),
        }
        updates = {column: value for key, (column, value) in fields.items() if values[key] != person[key]}
        group_changed = payload.group != person["group"]
        if not updates and not group_changed:
            return person

        people = tables["People"]
        row_index, row = _person_row(tables, person_id, person["revision"])
        saved_id = _text(row.get("person id"))
        if not saved_id:
            saved_id = f"P-{uuid4()}"
            updates["person id"] = saved_id
        changes = _update_fields(ids["People"], people, row_index, updates)

        if group_changed:
            groups = tables[GROUPS_TAB]
            if _columns(groups)[:2] != ["Group", "Person ID"]:
                raise HTTPException(503, "The Board Groups worksheet must start with Group and Person ID columns.")
            memberships = [index for index, row in _indexed_records(groups) if _text(row.get("person id")) == saved_id]
            if payload.group and memberships:
                changes.extend(_update_fields(ids[GROUPS_TAB], groups, memberships[-1], {"group": payload.group}))
            elif payload.group:
                membership = [payload.group, saved_id]
                changes.append(_append(ids[GROUPS_TAB], [membership]))
                groups.append(membership)
            else:
                for index in memberships:
                    changes.extend(_update_fields(ids[GROUPS_TAB], groups, index, {"group": None, "person id": None}))

        try:
            _save(changes)
        except Exception:
            _write_error()
        return next(person for person in _board(tables)["people"] if person["id"] == saved_id)


# ---------- subtasks on people: saved in app.db under the Person ID (services/item_subtasks.py) ----------

class PeopleSubtasksIn(BaseModel):
    key: str
    subtasks: list


@router.get("/people-subtasks")
def people_subtasks(user: dict = Depends(require_section(SECTION))):
    """Every person's subtasks by Person ID, and whether this person may change them."""
    return {"can_edit": check_section_access(user, SECTION, need_edit=True), "items": item_subtasks.read_all("onboarding:people")}


@router.put("/people-subtasks")
def save_people_subtasks(payload: PeopleSubtasksIn, user: dict = Depends(require_section(SECTION, need_edit=True))):
    """Replace one person's subtasks; the page sends the whole list. A sheet row without a Person ID
    has none to key on yet: saving that person once gives them one."""
    if payload.key.startswith("sheet-row:"):
        raise HTTPException(status_code=422, detail="Save this person once to give them a Person ID, then add subtasks.")
    return {"key": payload.key, "subtasks": item_subtasks.write("onboarding:people", payload.key, payload.subtasks, user)}
