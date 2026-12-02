from hashlib import sha256
from json import dumps
from uuid import uuid4

from fastapi import HTTPException

from routes import custom_pages as catalogs
from services.sheets import batch_update, get_spreadsheet_sheets_metadata, read_sheet

TAB_NAME = "Settings Tags"


def _read(workbook: str) -> tuple[list[dict], dict, list[list]]:
    sheets = get_spreadsheet_sheets_metadata(workbook, force_refresh=True)
    if not sheets:
        raise HTTPException(503, "The dashboard could not read the onboarding Google Sheet.")
    props = next((item["properties"] for item in sheets
                  if item.get("properties", {}).get("title", "").casefold() == TAB_NAME.casefold()), {})
    rows = read_sheet(workbook, catalogs._quoted_sheet_range(props["title"], "A1:ZZ")) if props else []
    if rows and (len(rows[0]) < 2 or rows[0][1] != catalogs._TAG_RECORD_KEY_HEADER):
        raise HTTPException(409, "The Settings Tags worksheet already contains a different format.")
    return sheets, props, rows


def _revision(rows: list[list]) -> str:
    # The Sheets values API trims trailing blank cells and rows.
    trimmed = [list(row) for row in rows]
    for row in trimmed:
        while row and row[-1] == "":
            row.pop()
    while trimmed and not trimmed[-1]:
        trimmed.pop()
    return sha256(dumps(trimmed).encode()).hexdigest()


def _response(workbook: str, props: dict, rows: list[list], record_id: str) -> dict:
    categories, records = catalogs._tag_matrix_from_values(rows)
    record = next((row for row in records if row["key"] == record_id), None)
    gid = props.get("sheetId")
    return {
        "exists": bool(props), "record_exists": record is not None,
        "tab_name": props.get("title", TAB_NAME), "source_id": "onboarding-settings",
        "sheet_url": f"https://docs.google.com/spreadsheets/d/{workbook}/edit?gid={gid}#gid={gid}" if gid is not None else "",
        "categories": categories if rows else [{"name": "Tags", "tags": []}],
        "selected_tags": list(dict.fromkeys(tag for group in record["assignments"].values() for tag in group)) if record else [],
        "revision": _revision(rows),
    }


def read(workbook: str, record_id: str) -> dict:
    _, props, rows = _read(workbook)
    return _response(workbook, props, rows, record_id)


def save(workbook: str, record_id: str, name: str, payload) -> dict:
    sheets, props, current = _read(workbook)
    if payload.revision != _revision(current):
        raise HTTPException(409, "Settings tags changed in the sheet. Refresh the tags before saving.")
    categories = catalogs._normalise_tag_catalog(payload.categories)
    if any(any(character in tag for character in "\n\r") for category in categories for tag in category["tags"]):
        raise HTTPException(422, "Tags must be on a single line.")
    _, records = catalogs._tag_matrix_from_values(current)
    previous = payload.previous_category_names
    renamed = {category["name"]: old for category, old in zip(categories, previous)} if len(categories) == len(previous) else {}
    allowed = {category["name"]: {tag.casefold() for tag in category["tags"]} for category in categories}
    next_records = []
    for record in records:
        if record["key"] == record_id:
            continue
        assignments = {}
        for label, tags in allowed.items():
            source = label if label in record["assignments"] else renamed.get(label, label)
            assignments[label] = [tag for tag in record["assignments"].get(source, []) if tag.casefold() in tags]
        next_records.append({**record, "assignments": assignments})
    selected = {tag.strip().casefold() for tag in payload.selected_tags}
    assignments = {item["name"]: [tag for tag in item["tags"] if tag.casefold() in selected] for item in categories}
    next_records.append({"name": name, "key": record_id, "assignments": assignments})
    matrix = catalogs._tag_catalog_matrix(categories, next_records)
    height = max(len(current), len(matrix))
    width = max(2, *(len(row) for row in [*current, *matrix]))
    requests = []
    if not props:
        ids = {item.get("properties", {}).get("sheetId") for item in sheets}
        gid = uuid4().int % 2_000_000_000
        while gid in ids:
            gid = uuid4().int % 2_000_000_000
        props = {"title": TAB_NAME, "sheetId": gid, "gridProperties": {"rowCount": max(100, height), "columnCount": max(10, width)}}
        requests.append({"addSheet": {"properties": props}})
    gid = props["sheetId"]
    grid = props.get("gridProperties", {})
    for dimension, required, current_size in (("ROWS", height, grid.get("rowCount", height)), ("COLUMNS", width, grid.get("columnCount", width))):
        if required > current_size:
            requests.append({"appendDimension": {"sheetId": gid, "dimension": dimension, "length": required - current_size}})
    requests.extend([
        {"updateCells": {
            "range": {"sheetId": gid, "startRowIndex": 0, "endRowIndex": height, "startColumnIndex": 0, "endColumnIndex": width},
            "rows": [{"values": [{"userEnteredValue": {"stringValue": str(value)}} if value else {} for value in row]} for row in matrix],
            "fields": "userEnteredValue",
        }},
        {"updateDimensionProperties": {
            "range": {"sheetId": gid, "dimension": "COLUMNS", "startIndex": 0, "endIndex": 2},
            "properties": {"hiddenByUser": True}, "fields": "hiddenByUser",
        }},
    ])
    batch_update(workbook, requests, retry_on_error=False)
    return _response(workbook, props, matrix, record_id)
