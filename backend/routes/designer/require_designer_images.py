# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations

import csv
import io
import mimetypes
import re
from concurrent.futures import ThreadPoolExecutor
import time
from urllib.parse import parse_qsl, urlencode, unquote, urlparse, urlunparse

import requests
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from googleapiclient.errors import HttpError
from pydantic import BaseModel

from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
from config import settings
from database import get_db, resolve_user_names
from routes.drive import _resolve_folder_for_connection, _friendly_drive_error
from services.google_drive_service import create_file_in_folder, get_drive_service, get_file_bytes, get_user_sheets_service
from services.designer_pdp import chip_links, column_letter as pdp_column_letter, find_image_column, link_images, pdp_index
from services.sheets import _get_service, get_sheet_title_by_gid, read_sheet_cached, write_sheet, append_sheet_rows, get_sheet_id_by_title, batch_update

router = APIRouter(prefix="/api/v1/designer", tags=["designer"])


def _require_designer_images(key: str, *, need_edit: bool = False):
    base = require_section("designer", need_edit=need_edit, need_sub_view="can_sub_view_designer_images")

    def checker(user: dict = Depends(base)):
        enforce_dashboard_feature(user, "designer", key)
        return user
    return checker


def _require_designer_sheet_read(user: dict = Depends(require_section(["drive", "designer", "task_tracker"]))):
    # The same sheet powers other dashboards independently of Designer.
    if any(check_section_access(user, section) for section in ("drive", "task_tracker")):
        return user
    if not check_section_access(user, "designer", need_sub_view="can_sub_view_designer_option1"):
        raise HTTPException(status_code=403, detail="Designer Option 1 access required")
    return user


def _require_designer_image_content(user: dict = Depends(require_section(["drive", "task_tracker", "task_management", "designer"]))):
    # Adding an image to the pipeline stores this endpoint as its stable URL.
    # Pipeline readers still need the original Designer grant, but must not
    # also acquire the Images-tab grant merely to render an existing asset.
    if any(check_section_access(user, section) for section in ("drive", "task_tracker", "task_management")):
        return user
    if not check_section_access(user, "designer", need_sub_view="can_sub_view_designer_images"):
        raise HTTPException(status_code=403, detail="Designer Images access required")
    enforce_dashboard_feature(user, "designer", "can_feature_des_images_sheet")
    return user


def _require_designer_sheet_options(user: dict = Depends(require_section("designer"))):
    keys = []
    if check_section_access(user, "designer", need_sub_view="can_sub_view_designer_images"):
        keys.append("can_feature_des_image_assign")
    if (check_section_access(user, "designer", need_sub_view="can_sub_view_designer_option1")
            and check_section_access(user, "designer", need_sub_edit_details=True)):
        # The same dropdown metadata is preloaded by either details workspace.
        keys.extend(
            f"can_feature_des_{source}_{tab}"
            for source in ("o1", "o2")
            for tab in ("overview", "info", "planning", "result", "info_template", "custom_tools")
        )
        keys.append("can_feature_des_o2_workspace")
    for key in keys:
        try:
            enforce_dashboard_feature(user, "designer", key)
            return user
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
    raise HTTPException(status_code=403, detail="Designer details or image assignment access required")


IMAGE_URL_RE = re.compile(r"https?://[^\s\"'<>]+", re.IGNORECASE)
IMAGE_EXT_RE = re.compile(r"\.(png|jpe?g|webp|gif|bmp|tiff?)(?:$|[?#])", re.IGNORECASE)
SHEET_ID_RE = re.compile(r"docs\.google\.com/spreadsheets/d/([a-zA-Z0-9_-]+)")
SHEET_GID_RE = re.compile(r"(?:[?#&]|^)gid=(\d+)")
DRIVE_FILE_ID_RE = re.compile(r"(?:/d/|id=|/folders/)([a-zA-Z0-9_-]{20,})")
ASSET_CODE_RE = re.compile(r"\b(?:M-ED|BG-ST|DS-HC|ST|BG|HC)[-_]?[A-Z0-9_-]*\d[A-Z0-9_-]*(?:\.(?:png|jpe?g|webp|gif|bmp|tiff?|mp4|mov|webm))?", re.IGNORECASE)
MAX_DROPDOWN_OPTIONS = 30
MAX_OPTION_LENGTH = 40
MIN_ROWS_TO_JUDGE_UNIQUENESS = 5
DRIVE_ASSET_CACHE_TTL_SECONDS = 300
_DRIVE_ASSET_CACHE: dict[str, tuple[float, dict[str, dict]]] = {}


DESIGNER_TRACKER_FIELDS = {
    "task_id": {"label": "Task ID", "column": 0, "section": "brief"},
    "content_type": {"label": "Content Type", "column": 1, "section": "brief"},
    "model": {"label": "Model", "column": 2, "section": "brief"},
    "dress": {"label": "Dress", "column": 3, "section": "brief"},
    "background": {"label": "Background", "column": 4, "section": "brief"},
    "scene": {"label": "Scene", "column": 5, "section": "brief"},
    "time_of_day": {"label": "Time of day", "column": 6, "section": "brief"},
    "lighting": {"label": "Lighting", "column": 7, "section": "brief"},
    "camera_angle": {"label": "Camera Angle", "column": 8, "section": "brief"},
    "style": {"label": "Style", "column": 9, "section": "brief"},
    "movement": {"label": "Movement", "column": 10, "section": "brief"},
    "model_pose": {"label": "Model Pose & interaction", "column": 11, "section": "brief"},
    "quality": {"label": "Quality", "column": 12, "section": "brief"},
    "image_date": {"label": "Date", "column": 13, "section": "image_generation"},
    "image_output": {"label": "High res pic", "column": 14, "section": "image_generation"},
    "image_status": {"label": "Re-Work Status", "column": 15, "section": "image_generation"},
    "image_assigned": {"label": "Assigned", "column": 16, "section": "image_generation"},
    "image_prompt": {"label": "Prompt", "column": 17, "section": "image_generation"},
    "image_note": {"label": "Note", "column": 18, "section": "image_generation"},
    "image_varinder_note": {"label": "Varinder Note", "column": 19, "section": "image_generation"},
    "video_date": {"label": "Date", "column": 20, "section": "short_video"},
    "video_output": {"label": "4 sec video", "column": 21, "section": "short_video"},
    "video_status": {"label": "Re-Work Status", "column": 22, "section": "short_video"},
    "video_assigned": {"label": "Assigned", "column": 23, "section": "short_video"},
    "video_note": {"label": "Notes", "column": 24, "section": "short_video"},
    "video_varinder_note": {"label": "Varinder Note", "column": 25, "section": "short_video"},
    "final_date": {"label": "Date", "column": 26, "section": "final_video"},
    "final_output": {"label": "Final 8-10 sec video", "column": 27, "section": "final_video"},
    "final_idea": {"label": "Idea", "column": 28, "section": "final_video"},
}

DESIGNER_TRACKER_STAGES = [
    {
        "key": "brief",
        "label": "Creative Brief",
        "deliverable": "Inputs",
        "fields": [
            "content_type",
            "model",
            "dress",
            "background",
            "scene",
            "time_of_day",
            "lighting",
            "camera_angle",
            "style",
            "movement",
            "model_pose",
            "quality",
        ],
    },
    {
        "key": "image_generation",
        "label": "Image Generation",
        "deliverable": "High res pic",
        "date_field": "image_date",
        "output_field": "image_output",
        "status_field": "image_status",
        "assigned_field": "image_assigned",
        "note_fields": ["image_prompt", "image_note", "image_varinder_note"],
        "fields": [
            "image_date",
            "image_output",
            "image_status",
            "image_assigned",
            "image_prompt",
            "image_note",
            "image_varinder_note",
        ],
    },
    {
        "key": "short_video",
        "label": "4 Sec Video",
        "deliverable": "4 sec video",
        "date_field": "video_date",
        "output_field": "video_output",
        "status_field": "video_status",
        "assigned_field": "video_assigned",
        "note_fields": ["video_note", "video_varinder_note"],
        "fields": [
            "video_date",
            "video_output",
            "video_status",
            "video_assigned",
            "video_note",
            "video_varinder_note",
        ],
    },
    {
        "key": "final_video",
        "label": "Final Video",
        "deliverable": "Final 8-10 sec video",
        "date_field": "final_date",
        "output_field": "final_output",
        "note_fields": ["final_idea"],
        "fields": ["final_date", "final_output", "final_idea"],
    },
]


TRACKER_SHEET_DEFAULT_HEADERS = [
    "Task ID",
    "Content Type",
    "Model",
    "Dress",
    "Background",
    "High res pic",
    "Re-Work Status",
    "Assigned",
    "Prompt",
    "Note",
    "Notes",
    "4 sec video",
    "Video Status",
    "Video Assigned",
    "Final 8-10 sec video",
    "Idea",
    "Complete",
]

TRACKER_SHEET_DROPDOWN_HINTS = {
    "content type",
    "model",
    "background",
    "scene",
    "time of day",
    "lighting",
    "camera angle",
    "style",
    "movement",
    "model po",
    "model pose",
    "model pose & interaction",
    "quality",
    "re-work status",
    "rework status",
    "video status",
    "assigned",
    "video assigned",
}


class DesignerImageDriveLinkRequest(BaseModel):
    driveFileId: str


class DesignerGoogleSheetRequest(BaseModel):
    sheetUrl: str
    connectionKey: str


class DesignerImageUrlRequest(BaseModel):
    imageUrl: str
    connectionKey: str
    folderId: str = "root"


class DesignerTrackerCellUpdate(BaseModel):
    connectionKey: str
    sheetRowId: int | None = None
    taskId: str | None = None
    field: str
    value: str = ""




class DesignerTrackerSheetCellUpdate(BaseModel):
    connectionKey: str
    rowNumber: int
    columnKey: str | None = None
    columnIndex: int | None = None
    value: str = ""


class DesignerTrackerSheetDeleteRow(BaseModel):
    connectionKey: str
    rowNumber: int


class DesignerTrackerSheetRenameColumn(BaseModel):
    connectionKey: str
    columnIndex: int
    name: str = ""


class DesignerTrackerSheetDeleteColumn(BaseModel):
    connectionKey: str
    columnIndex: int

def _filename_from_url(url: str, fallback: str) -> str:
    path = unquote(urlparse(url).path or "")
    name = path.rstrip("/").split("/")[-1]
    return name or fallback


def _detect_image_urls(value: object) -> list[str]:
    text = str(value or "").strip()
    if not text:
        return []
    matches = IMAGE_URL_RE.findall(text)
    if not matches and text.lower().startswith(("http://", "https://")):
        matches = [text]
    return [m.rstrip("),;]") for m in matches if IMAGE_EXT_RE.search(m) or "image" in m.lower()]


def _extract_spreadsheet_id(sheet_url: str) -> str:
    match = SHEET_ID_RE.search((sheet_url or "").strip())
    if not match:
        raise HTTPException(status_code=400, detail="Enter a valid Google Sheet URL.")
    return match.group(1)




def _extract_sheet_gid(sheet_url: str) -> int | None:
    match = SHEET_GID_RE.search((sheet_url or "").strip())
    if not match:
        return None
    try:
        return int(match.group(1))
    except Exception:
        return None


def _column_letter(index: int) -> str:
    n = index + 1
    out = ""
    while n:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def _cell(row: list[object], index: int) -> str:
    if index >= len(row):
        return ""
    return str(row[index] or "").strip()


def _resolve_sheet_title_from_meta(sheet_url: str, meta: dict) -> str:
    gid = _extract_sheet_gid(sheet_url)
    sheets = meta.get("sheets") or []
    if gid is not None:
        for sheet in sheets:
            props = sheet.get("properties", {})
            if props.get("sheetId") == gid:
                return props.get("title") or "Sheet1"
    first = sheets[0].get("properties", {}).get("title") if sheets else None
    return first or "Sheet1"


def _designer_connected_sheet(connection_key: str) -> dict:
    spreadsheet_id = (settings.TASK_TRACKER_SHEET_ID or "").strip()
    if not spreadsheet_id:
        raise HTTPException(status_code=500, detail="TASK_TRACKER_SHEET_ID is not configured.")
    raw_gid = str(settings.TASK_TRACKER_SHEET_GID or "").strip()
    gid = int(raw_gid) if raw_gid.isdigit() else None
    sheet_name = (settings.TASK_TRACKER_SHEET_TAB or "").strip()
    if gid is not None:
        sheet_name = get_sheet_title_by_gid(spreadsheet_id, gid) or sheet_name
    if not sheet_name:
        sheet_name = "Prompt system"
    sheet_url = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit"
    if gid is not None:
        sheet_url = f"{sheet_url}?gid={gid}#gid={gid}"
    return {
        "id": 0,
        "sheet_url": sheet_url,
        "sheet_name": sheet_name,
        "spreadsheet_id": spreadsheet_id,
        "gid": gid,
    }


def _tracker_field(field_key: str, value: str = "") -> dict:
    spec = DESIGNER_TRACKER_FIELDS[field_key]
    return {
        "key": field_key,
        "label": spec["label"],
        "value": value,
        "section": spec["section"],
        "editable": True,
    }


def _status_progress(status: str, has_output: bool = False) -> tuple[str, int]:
    normalized = (status or "").strip().lower()
    if normalized == "approved":
        return "Approved", 100
    if normalized in {"rejected", "reject"}:
        return "Rejected", 0
    if normalized in {"re-work", "rework", "re work"}:
        return "Re-work", 35
    if normalized in {"new", "not started"}:
        return "New", 0
    if has_output:
        return "In Review", 80
    return "Waiting", 0


def _split_assignees(value: str) -> list[str]:
    return [part.strip() for part in re.split(r"[/,;]+", value or "") if part.strip()]


def _find_tracker_row(
    rows: list[list[object]],
    sheet_row_id: int | None,
    task_id: str | None,
    item_label: str | None = None,
) -> tuple[int, list[object]]:
    row_lookup_error = ""
    if sheet_row_id and sheet_row_id >= 1:
        index = sheet_row_id - 1
        if 0 <= index < len(rows):
            return sheet_row_id, rows[index]
        row_lookup_error = f"Sheet row {sheet_row_id} was not found."

    candidates = [value.strip().lower() for value in [task_id or "", item_label or ""] if value and value.strip()]
    if candidates:
        for row_num, row in enumerate(rows, start=1):
            row_values = [_cell(row, index).lower() for index in range(min(len(row), 29))]
            filenames = [_filename_from_url(value, "").lower() for value in row_values if value.startswith("http")]
            for candidate in candidates:
                if _cell(row, 0).lower() == candidate:
                    return row_num, row
                if candidate in row_values or candidate in filenames:
                    return row_num, row
    detail = row_lookup_error or "No matching task row was found in the configured Task Tracker sheet."
    raise HTTPException(status_code=404, detail=detail)


def _linked_designer_work_orders(sheet_row_id: int, task_id: str, item_label: str | None = None) -> list[dict]:
    clauses = []
    params: list[object] = []
    if sheet_row_id:
        clauses.append("(w.imported_from LIKE ? OR w.description LIKE ?)")
        params.extend([f"%Row {sheet_row_id}%", f"%Row: {sheet_row_id}%"])
    if task_id:
        clauses.append("(w.title LIKE ? OR w.description LIKE ? OR w.imported_from LIKE ?)")
        params.extend([f"%{task_id}%", f"%{task_id}%", f"%{task_id}%"])
    if item_label:
        clauses.append("(w.title LIKE ? OR w.description LIKE ?)")
        params.extend([f"%{item_label}%", f"%File: {item_label}%"])
    if not clauses:
        return []
    try:
        with get_db() as conn:
            rows = conn.execute(
                f"""
                SELECT w.sqlid as id, w.display_id, w.title, w.status, w.priority,
                       w.created_at, w.deadline, w.progress_percent,
                       (SELECT group_concat(a.user_id)
                        FROM work_order_assignees a
                        WHERE a.work_order_id = w.sqlid) as assignee_ids,
                       w.created_by
                FROM work_orders w
                WHERE {" OR ".join(clauses)}
                ORDER BY w.updated_at DESC, w.sqlid DESC
                LIMIT 8
                """,
                params,
            ).fetchall()
        result = []
        user_ids = set()
        parsed = []
        for row in rows:
            ids = [int(i) for i in (row["assignee_ids"] or "").split(",") if i]
            parsed.append((row, ids))
            user_ids.update(ids)
            if row["created_by"]:
                user_ids.add(row["created_by"])
        names = resolve_user_names(user_ids)
        for row, ids in parsed:
            d = dict(row)
            d.pop("assignee_ids", None)
            d.pop("created_by", None)
            d["assignee_names"] = ", ".join(names.get(uid, "") for uid in ids)
            d["created_by_name"] = names.get(row["created_by"], "") if row["created_by"] else None
            result.append(d)
        return result
    except Exception as exc:
        print(f"[DesignerTaskTracker] Linked work order lookup skipped: {exc}")
        return []


def _designer_task_tracker_payload(connection_key: str, sheet_row_id: int | None, task_id: str | None, item_label: str | None = None) -> dict:
    source = _designer_connected_sheet(connection_key)
    range_name = f"'{source['sheet_name']}'!A1:AC"
    try:
        rows = read_sheet_cached(source["spreadsheet_id"], range_name, ttl=15, force_refresh=True)
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not read Designer task tracker sheet. Share the sheet with the app service account as Editor. {exc}",
        )
    if not rows:
        raise HTTPException(status_code=404, detail="Designer task tracker sheet is empty.")

    actual_row, row = _find_tracker_row(rows, sheet_row_id, task_id, item_label)
    values = {key: _cell(row, spec["column"]) for key, spec in DESIGNER_TRACKER_FIELDS.items()}
    resolved_task_id = values.get("task_id") or task_id or ""

    stages = []
    for stage in DESIGNER_TRACKER_STAGES:
        fields = [_tracker_field(key, values.get(key, "")) for key in stage["fields"]]
        if stage["key"] == "brief":
            required = [values.get(key, "") for key in stage["fields"]]
            completed = sum(1 for value in required if value)
            progress = round((completed / len(required)) * 100) if required else 0
            status = "Ready" if progress >= 80 else "Needs Inputs"
            assigned = []
            output = ""
            date_value = ""
            notes = ""
        else:
            output = values.get(stage.get("output_field", ""), "")
            raw_status = values.get(stage.get("status_field", ""), "")
            status, progress = _status_progress(raw_status, bool(output))
            assigned = _split_assignees(values.get(stage.get("assigned_field", ""), ""))
            date_value = values.get(stage.get("date_field", ""), "")
            notes = "\n".join(
                values.get(key, "")
                for key in stage.get("note_fields", [])
                if values.get(key, "")
            )
            if stage["key"] == "final_video" and output:
                status, progress = "Completed", 100
        stages.append({
            "key": stage["key"],
            "label": stage["label"],
            "deliverable": stage["deliverable"],
            "status": status,
            "assigned_to": assigned,
            "date": date_value,
            "output": output,
            "notes": notes,
            "progress": progress,
            "fields": fields,
        })

    overall_progress = round(sum(stage["progress"] for stage in stages) / len(stages)) if stages else 0
    current_stage = next((stage for stage in stages if stage["progress"] < 100), stages[-1] if stages else None)

    return {
        "source": {
            "spreadsheet_id": source["spreadsheet_id"],
            "sheet_name": source["sheet_name"],
            "gid": source["gid"],
            "sheet_url": source["sheet_url"],
        },
        "sheet_row": actual_row,
        "task_id": resolved_task_id,
        "content_type": values.get("content_type", ""),
        "overall_progress": overall_progress,
        "current_stage": current_stage["label"] if current_stage else "",
        "fields": [_tracker_field(key, values.get(key, "")) for key in DESIGNER_TRACKER_FIELDS],
        "brief_fields": [_tracker_field(key, values.get(key, "")) for key in DESIGNER_TRACKER_STAGES[0]["fields"]],
        "stages": stages,
        "linked_work_orders": _linked_designer_work_orders(actual_row, resolved_task_id, item_label),
    }

def _extract_image_rows(rows: list[list[object]]) -> list[tuple[str, int]]:
    if not rows:
        raise HTTPException(status_code=400, detail="The sheet is empty.")
    extracted: list[tuple[str, int]] = []
    for row_index, row in enumerate(rows, start=1):
        for cell in row:
            for url in _detect_image_urls(cell):
                extracted.append((url, row_index))
    if not extracted:
        raise HTTPException(status_code=400, detail="No image URLs were found in the sheet.")
    return extracted


def _extract_sheet_chip_images(
    sheets_service, spreadsheet_id: str, sheet_title: str, rows: list[list[object]],
) -> list[tuple[str, int, str, str]]:
    """(image_url, row_number, sku, source_file_id) for a manually connected sheet
    that has the PDP image column; same chip parsing and Drive walk as the SKU search."""
    column = find_image_column(rows[0]) if rows else None
    if column is None:
        return []
    letter = pdp_column_letter(column)
    result = sheets_service.spreadsheets().get(
        spreadsheetId=spreadsheet_id, ranges=[f"'{sheet_title}'!{letter}2:{letter}"], includeGridData=True,
        fields="sheets(data(rowData(values(hyperlink,chipRuns,textFormatRuns))))",
    ).execute()
    data = ((result.get("sheets") or [{}])[0].get("data") or [{}])[0]
    extracted: list[tuple[str, int, str, str]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for row_number, row_data in enumerate(data.get("rowData") or [], start=2):
            sku = _cell(rows[row_number - 1], 0) if row_number - 1 < len(rows) else ""
            seen: set[str] = set()
            for file_id, mime in chip_links((row_data.get("values") or [{}])[0]):
                for image in link_images(file_id, mime, pool):
                    if image.file_id not in seen:
                        seen.add(image.file_id)
                        extracted.append((_drive_asset_url(image.file_id), row_number, sku, image.file_id))
    return extracted


def _sheet_image_rows(rows: list[list[object]], chip_rows: list[tuple[str, int, str, str]]) -> list[tuple]:
    """A sheet with the image column uses only that column (images) and column A (SKU).
    Any other sheet keeps the original behaviour: plain image URLs anywhere."""
    if rows and find_image_column(rows[0]) is not None:
        if not chip_rows:
            raise HTTPException(status_code=400, detail=f"No Drive images were found in the {settings.DESIGNER_PDP_IMAGE_COLUMN} column.")
        return list(chip_rows)
    return _extract_image_rows(rows)


def _persist_designer_sheet(
    *,
    source_type: str,
    connection_key: str,
    sheet_name: str,
    image_rows: list[tuple],
    user_id: int,
    drive_file_id: str | None = None,
    spreadsheet_id: str | None = None,
    sheet_url: str | None = None,
    existing_sheet_id: int | None = None,
    image_drive_file_id: str | None = None,
) -> dict:
    with get_db() as conn:
        existing_drive_files: dict[tuple[str, int], str] = {}
        if existing_sheet_id:
            row = conn.execute("SELECT id FROM designer_sheets WHERE id = ? AND connection_key = ?", (existing_sheet_id, connection_key)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Designer sheet not found.")
            existing_rows = conn.execute(
                """
                SELECT image_url, row_number, drive_file_id
                FROM designer_images
                WHERE sheet_id = ? AND drive_file_id IS NOT NULL
                """,
                (existing_sheet_id,),
            ).fetchall()
            existing_drive_files = {
                (r["image_url"], int(r["row_number"])): r["drive_file_id"]
                for r in existing_rows
            }
            conn.execute("DELETE FROM designer_images WHERE sheet_id = ?", (existing_sheet_id,))
            sheet_id = int(existing_sheet_id)
        else:
            cur = conn.execute(
                """
                INSERT INTO designer_sheets
                    (source_type, drive_file_id, connection_key, spreadsheet_id, sheet_url, sheet_name, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (source_type, drive_file_id, connection_key, spreadsheet_id, sheet_url, sheet_name, user_id),
            )
            sheet_id = int(cur.lastrowid)
        conn.executemany(
            "INSERT INTO designer_images (sheet_id, image_url, row_number, drive_file_id, sku, source_file_id) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (
                    sheet_id, entry[0], entry[1],
                    image_drive_file_id or existing_drive_files.get((entry[0], entry[1])),
                    entry[2] if len(entry) > 2 else None,
                    entry[3] if len(entry) > 3 else None,
                )
                for entry in image_rows
            ],
        )
    return {
        "id": sheet_id,
        "driveFileId": image_drive_file_id or drive_file_id,
        "spreadsheetId": spreadsheet_id,
        "sheetName": sheet_name,
        "sourceType": source_type,
        "imageCount": len(image_rows),
    }


def _read_google_sheet_rows(sheet_url: str, user_id: int) -> tuple[str, str, list[list[object]]]:
    spreadsheet_id = _extract_spreadsheet_id(sheet_url)
    try:
        service = get_user_sheets_service(user_id)
        meta = service.spreadsheets().get(spreadsheetId=spreadsheet_id).execute()
        sheets = meta.get("sheets") or []
        if not sheets:
            raise HTTPException(status_code=400, detail="The Google Sheet has no worksheets.")
        sheet_title = _resolve_sheet_title_from_meta(sheet_url, meta)
        result = service.spreadsheets().values().get(
            spreadsheetId=spreadsheet_id,
            range=f"'{sheet_title}'",
        ).execute()
        rows = result.get("values") or []
        return spreadsheet_id, sheet_title, rows
    except HTTPException:
        raise
    except PermissionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except HttpError as exc:
        status = getattr(exc, "status_code", None) or getattr(getattr(exc, "resp", None), "status", None)
        if status in (401, 403):
            raise HTTPException(status_code=403, detail="Permission denied. Share the Google Sheet with the connected Google account.")
        if status == 404:
            raise HTTPException(status_code=404, detail="Google Sheet not found. It may be deleted or not shared.")
        raise HTTPException(status_code=502, detail=f"Google Sheets API error: {exc}")


def _read_sheet_rows(filename: str, content: bytes) -> list[list[object]]:
    lower = filename.lower()
    if lower.endswith(".csv"):
        text = content.decode("utf-8-sig", errors="replace")
        return list(csv.reader(io.StringIO(text)))
    if lower.endswith((".xlsx", ".xls")):
        try:
            from openpyxl import load_workbook
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Excel parser is not installed: {exc}")
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb.active
        return [list(row) for row in ws.iter_rows(values_only=True)]
    raise HTTPException(status_code=400, detail="Upload an xlsx, xls, or csv file.")


def _validate_image_upload(filename: str, mime_type: str | None) -> None:
    lower_name = (filename or "").lower()
    lower_mime = (mime_type or "").lower()
    if lower_mime.startswith("image/"):
        return
    if re.search(r"\.(png|jpe?g|webp|gif|bmp|tiff?|svg)$", lower_name):
        return
    raise HTTPException(status_code=400, detail="Choose a valid image file.")


def _download_image_url(image_url: str) -> tuple[bytes, str, str]:
    clean_url = (image_url or "").strip()
    if not clean_url.lower().startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="Enter a valid image URL.")
    if not (_detect_image_urls(clean_url) or "image" in clean_url.lower()):
        raise HTTPException(status_code=400, detail="Enter a direct image URL.")
    try:
        resp = requests.get(clean_url, timeout=30)
        resp.raise_for_status()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not download image URL: {exc}")
    mime_type = (resp.headers.get("content-type") or mimetypes.guess_type(clean_url)[0] or "image/jpeg").split(";", 1)[0].strip()
    if not mime_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="The URL did not return an image.")
    filename = _filename_from_url(clean_url, "designer-image")
    if "." not in filename:
        ext = mimetypes.guess_extension(mime_type) or ".jpg"
        filename = f"{filename}{ext}"
    return resp.content, mime_type, filename


@router.post("/sheets")
async def upload_designer_sheet(
    sheet: UploadFile = File(...),
    connectionKey: str = Form(...),
    folderId: str = Form("root"),
    user: dict = Depends(_require_designer_images("can_feature_des_image_upload", need_edit=True)),
):
    if not connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
    try:
        content = await sheet.read()
        rows = _read_sheet_rows(sheet.filename or "sheet", content)
        target_folder, owner_service = _resolve_folder_for_connection(connectionKey, folderId, user, for_write=True)
        if connectionKey and not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account.",
            )
        mime_type = sheet.content_type or mimetypes.guess_type(sheet.filename or "")[0] or "application/octet-stream"
        drive_meta = create_file_in_folder(target_folder, sheet.filename or "designer-sheet", content, mime_type, service=owner_service)

        extracted = _extract_image_rows(rows)
        return _persist_designer_sheet(
            source_type="upload",
            connection_key=connectionKey,
            sheet_name=sheet.filename or "designer-sheet",
            image_rows=extracted,
            user_id=int(user.get("id") or 0),
            drive_file_id=drive_meta.get("fileId"),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(exc))


@router.post("/google-sheets")
async def connect_designer_google_sheet(
    req: DesignerGoogleSheetRequest,
    user: dict = Depends(_require_designer_images("can_feature_des_image_upload", need_edit=True)),
):
    if not req.connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
    _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    spreadsheet_id, sheet_name, rows = _read_google_sheet_rows(req.sheetUrl, int(user.get("id") or 0))
    chip_rows = _extract_sheet_chip_images(get_user_sheets_service(int(user.get("id") or 0)), spreadsheet_id, sheet_name, rows)
    extracted = _sheet_image_rows(rows, chip_rows)
    return _persist_designer_sheet(
        source_type="google_sheet",
        connection_key=req.connectionKey,
        sheet_name=sheet_name,
        image_rows=extracted,
        user_id=int(user.get("id") or 0),
        spreadsheet_id=spreadsheet_id,
        sheet_url=req.sheetUrl.strip(),
    )


@router.post("/images/upload")
async def upload_designer_image(
    image: UploadFile = File(...),
    connectionKey: str = Form(...),
    folderId: str = Form("root"),
    user: dict = Depends(_require_designer_images("can_feature_des_image_upload", need_edit=True)),
):
    if not connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
    try:
        content = await image.read()
        filename = image.filename or "designer-image"
        mime_type = image.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream"
        _validate_image_upload(filename, mime_type)
        target_folder, owner_service = _resolve_folder_for_connection(connectionKey, folderId, user, for_write=True)
        if connectionKey and not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account.",
            )
        drive_meta = create_file_in_folder(target_folder, filename, content, mime_type, service=owner_service)
        return _persist_designer_sheet(
            source_type="image_upload",
            connection_key=connectionKey,
            sheet_name="Uploaded Images",
            image_rows=[(filename, 1)],
            user_id=int(user.get("id") or 0),
            image_drive_file_id=drive_meta.get("fileId"),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(exc))


@router.post("/image-urls")
async def add_designer_image_url(
    req: DesignerImageUrlRequest,
    user: dict = Depends(_require_designer_images("can_feature_des_image_upload", need_edit=True)),
):
    if not req.connectionKey:
        raise HTTPException(status_code=400, detail="connectionKey is required")
    try:
        content, mime_type, filename = _download_image_url(req.imageUrl)
        target_folder, owner_service = _resolve_folder_for_connection(req.connectionKey, req.folderId, user, for_write=True)
        if req.connectionKey and not owner_service:
            raise HTTPException(
                status_code=400,
                detail="The owner of this Drive link hasn't connected their Google account.",
            )
        drive_meta = create_file_in_folder(target_folder, filename, content, mime_type, service=owner_service)
        return _persist_designer_sheet(
            source_type="image_url",
            connection_key=req.connectionKey,
            sheet_name="Image URLs",
            image_rows=[(req.imageUrl.strip(), 1)],
            user_id=int(user.get("id") or 0),
            sheet_url=req.imageUrl.strip(),
            image_drive_file_id=drive_meta.get("fileId"),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=_friendly_drive_error(exc))


@router.post("/sheets/{sheet_id}/refresh")
def refresh_designer_google_sheet(
    sheet_id: int,
    user: dict = Depends(_require_designer_images("can_feature_des_image_refresh", need_edit=True)),
):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM designer_sheets WHERE id = ?", (sheet_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Designer sheet not found.")
    if row["source_type"] != "google_sheet":
        raise HTTPException(status_code=400, detail="Only Google Sheet sources can be refreshed.")
    _resolve_folder_for_connection(row["connection_key"], "", user, for_write=True)
    spreadsheet_id, sheet_name, rows = _read_google_sheet_rows(row["sheet_url"], int(user.get("id") or 0))
    chip_rows = _extract_sheet_chip_images(get_user_sheets_service(int(user.get("id") or 0)), spreadsheet_id, sheet_name, rows)
    extracted = _sheet_image_rows(rows, chip_rows)
    return _persist_designer_sheet(
        source_type="google_sheet",
        connection_key=row["connection_key"],
        sheet_name=sheet_name,
        image_rows=extracted,
        user_id=int(user.get("id") or 0),
        spreadsheet_id=spreadsheet_id,
        sheet_url=row["sheet_url"],
        existing_sheet_id=sheet_id,
    )


def _extract_dropdown_columns(rows: list[list[object]]) -> list[dict]:
    """Turn a sheet into per-column dropdown options.

    A column qualifies when it has a header and a small set of short, repeated
    values (i.e. it reads like a dropdown, not free text / links / ids).
    """
    if not rows:
        return []
    header = [str(h or "").strip() for h in rows[0]]
    columns: list[dict] = []
    for col_index, name in enumerate(header):
        if not name:
            continue
        seen: dict[str, None] = {}
        filled = 0
        disqualified = False
        for row in rows[1:]:
            if col_index >= len(row):
                continue
            value = str(row[col_index] or "").strip()
            if not value:
                continue
            # A single long value or link means the column is free text / links, not a dropdown.
            if len(value) > MAX_OPTION_LENGTH or value.lower().startswith(("http://", "https://")):
                disqualified = True
                break
            filled += 1
            seen.setdefault(value, None)
            if len(seen) > MAX_DROPDOWN_OPTIONS:
                disqualified = True
                break
        if disqualified or not seen:
            continue
        # Every value unique across a decent sample means it's an id/free-text column.
        if filled >= MIN_ROWS_TO_JUDGE_UNIQUENESS and len(seen) == filled:
            continue
        columns.append({"name": name, "options": sorted(seen.keys())})
    return columns

def _sheet_name_range(sheet_name: str, cells: str) -> str:
    escaped = (sheet_name or "Sheet1").replace("'", "''")
    return f"'{escaped}'!{cells}"


def _normalized_header(value: object) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip())


def _sheet_column_key(header: str, index: int) -> str:
    cleaned = _normalized_header(header).lower()
    key = re.sub(r"[^a-z0-9]+", "_", cleaned).strip("_")
    return key or f"col_{index + 1}"


def _first_link(value: str) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    match = IMAGE_URL_RE.search(text)
    if match:
        return match.group(0).rstrip("),;]")
    if text.lower().startswith(("http://", "https://", "/api/")):
        return text
    return ""


def _drive_file_id_from_url(value: str) -> str:
    match = DRIVE_FILE_ID_RE.search(str(value or ""))
    return match.group(1) if match else ""


def _hyperlink_formula_url(formula: str) -> str:
    text = str(formula or "").strip()
    if not text or "hyperlink" not in text.lower():
        return ""
    match = re.search(r'HYPERLINK\s*\(\s*["\']([^"\']+)["\']', text, re.IGNORECASE)
    if match:
        return match.group(1).strip()
    match = IMAGE_URL_RE.search(text)
    return match.group(0).rstrip("),;]") if match else ""


def _asset_kind_from_link(link: str, mime_type: str = "") -> str:
    clean = str(link or "").strip().lower()
    mime = str(mime_type or "").strip().lower()
    if mime == "application/vnd.google-apps.folder" or "/folders/" in clean:
        return "folder"
    if mime.startswith("video/") or re.search(r"\.(mp4|mov|webm|m4v)(?:$|[?#])", clean, re.IGNORECASE):
        return "video"
    if mime.startswith("image/") or IMAGE_EXT_RE.search(clean):
        return "image"
    if "dropbox.com" in clean:
        return "dropbox"
    if "drive.google.com" in clean or "docs.google.com" in clean:
        return "drive"
    return "link"


def _drive_asset_url(file_id: str, mime_type: str = "") -> str:
    clean_id = str(file_id or "").strip()
    if not clean_id:
        return ""
    if str(mime_type or "").strip().lower() == "application/vnd.google-apps.folder":
        return f"https://drive.google.com/drive/folders/{clean_id}"
    return f"https://drive.google.com/open?id={clean_id}"


def _drive_asset_entry(item: dict) -> dict | None:
    file_id = str(item.get("id") or item.get("fileId") or "").strip()
    name = str(item.get("name") or item.get("fileName") or "").strip()
    mime_type = str(item.get("mimeType") or "").strip()
    url = _drive_asset_url(file_id, mime_type)
    if not file_id or not url:
        return None
    link = {
        "url": url,
        "sourceUrl": url,
        "title": name or "Drive asset",
        "mimeType": mime_type,
        "assetKind": _asset_kind_from_link(url, mime_type),
    }
    if mime_type.startswith(("image/", "video/")):
        link["streamUrl"] = f"/api/v1/drive/file/{file_id}"
    preview = None
    if mime_type.startswith(("image/", "video/")):
        preview = {
            "url": f"/api/v1/drive/thumbnail/{file_id}",
            "sourceUrl": url,
            "title": name or ("Drive video" if mime_type.startswith("video/") else "Drive image"),
        }
    return {"link": link, "preview": preview}


def _preview_image_url(link: str) -> str:
    clean = str(link or "").strip()
    parsed = urlparse(clean)
    if "dropbox.com" in parsed.netloc.lower():
        query = dict(parse_qsl(parsed.query, keep_blank_values=True))
        query.pop("dl", None)
        query["raw"] = "1"
        return urlunparse(parsed._replace(query=urlencode(query)))
    return clean


def _image_preview_from_link(link: str, title: str = "", mime_type: str = "") -> dict | None:
    clean = str(link or "").strip()
    if not clean:
        return None
    lower = clean.lower()
    mime = str(mime_type or "").lower()
    if "/folders/" in lower or mime == "application/vnd.google-apps.folder":
        return None
    drive_file_id = _drive_file_id_from_url(clean)
    if drive_file_id:
        if mime and not mime.startswith(("image/", "video/")) and not IMAGE_EXT_RE.search(clean):
            return None
        return {
            "url": f"/api/v1/drive/thumbnail/{drive_file_id}",
            "sourceUrl": clean,
            "title": title or ("Drive video" if mime.startswith("video/") else "Drive image"),
        }
    if clean.startswith("/api/") or IMAGE_EXT_RE.search(clean) or "image" in lower:
        return {"url": _preview_image_url(clean), "sourceUrl": clean, "title": title or _filename_from_url(clean, "Image")}
    return None


def _cell_preview_from_value(value: str, title: str = "") -> dict | None:
    return _image_preview_from_link(_first_link(value), title or value)


def _asset_lookup_keys(*values: object) -> list[str]:
    keys: list[str] = []
    seen: set[str] = set()

    def add(raw: object) -> None:
        value = str(raw or "").strip()
        if not value:
            return
        value = value.replace(chr(160), " ")
        candidates = [value]
        filename = _filename_from_url(value, "")
        if filename:
            candidates.append(filename)
        for part in re.split(r"[,;|]", value):
            part = part.strip()
            if part:
                candidates.append(part)
        for match in ASSET_CODE_RE.findall(value):
            candidates.append(match)
        for candidate in candidates:
            clean = re.sub(r"\s+", " ", str(candidate or "").strip().strip("'\""))
            if not clean:
                continue
            clean = clean.split("?")[0]
            variants = [clean]
            stem = re.sub(r"\.(png|jpe?g|webp|gif|bmp|tiff?|mp4|mov|webm)$", "", clean, flags=re.IGNORECASE)
            if stem and stem != clean:
                variants.append(stem)
            for variant in variants:
                key = variant.lower()
                if key and key not in seen:
                    seen.add(key)
                    keys.append(key)

    for value in values:
        add(value)
    return keys


def _is_asset_column(header: object) -> bool:
    value = str(header or "").lower()
    return any(term in value for term in ("model", "dress", "background", "pic", "image", "video"))


def _build_asset_lookup(
    rows: list[list[object]],
    columns: list[dict],
    cell_image_previews: dict[int, dict[int, dict]] | None = None,
    cell_links: dict[int, dict[int, dict]] | None = None,
) -> dict[str, dict]:
    lookup: dict[str, dict] = {}
    previews = cell_image_previews or {}
    links = cell_links or {}
    for row_number, row in enumerate(rows[1:], start=2):
        row_previews = previews.get(row_number, {})
        row_links = links.get(row_number, {})
        for column in columns:
            if not _is_asset_column(column.get("header", "")):
                continue
            column_index = int(column["index"])
            value = _cell(row, column_index)
            link = row_links.get(column_index)
            raw_link = _first_link(value)
            if not link and raw_link:
                link = {
                    "url": raw_link,
                    "sourceUrl": raw_link,
                    "title": value or column["header"],
                    "mimeType": "",
                    "assetKind": _asset_kind_from_link(raw_link, ""),
                }
            if link and not link.get("assetKind"):
                link = dict(link)
                link["assetKind"] = _asset_kind_from_link(link.get("url", ""), link.get("mimeType", ""))
            preview = row_previews.get(column_index) or _cell_preview_from_value(value, column["header"])
            if not link and not preview:
                continue
            if not link and preview:
                source = preview.get("sourceUrl") or preview.get("url")
                link = {
                    "url": source,
                    "sourceUrl": source,
                    "title": preview.get("title") or value or column["header"],
                    "mimeType": "",
                    "assetKind": _asset_kind_from_link(source, ""),
                }
            entry = {"link": link, "preview": preview}
            key_values = [value]
            if link:
                key_values.extend([link.get("title"), link.get("url"), link.get("sourceUrl")])
            if preview:
                key_values.extend([preview.get("title"), preview.get("sourceUrl")])
            for key in _asset_lookup_keys(*key_values):
                lookup.setdefault(key, entry)
    return lookup


def _lookup_asset(value: str, asset_lookup: dict[str, dict] | None) -> dict | None:
    if not value or not asset_lookup:
        return None
    for key in _asset_lookup_keys(value):
        match = asset_lookup.get(key)
        if match:
            return match
    return None


def _raw_links_from_value(value: str, fallback_title: str = "") -> list[dict]:
    links: list[dict] = []
    seen: set[str] = set()
    for match in IMAGE_URL_RE.findall(str(value or "")):
        clean = match.rstrip("),;]").strip()
        key = clean.lower()
        if not clean or key in seen:
            continue
        seen.add(key)
        links.append({
            "url": clean,
            "sourceUrl": clean,
            "title": fallback_title or _filename_from_url(clean, "Asset"),
            "mimeType": "",
            "assetKind": _asset_kind_from_link(clean, ""),
        })
    return links


def _asset_payload_from_link(link: dict, fallback_title: str = "") -> dict | None:
    url = str((link or {}).get("sourceUrl") or (link or {}).get("url") or "").strip()
    if not url:
        return None
    mime_type = str((link or {}).get("mimeType") or "")
    title = str((link or {}).get("title") or "").strip() or fallback_title or _filename_from_url(url, "Asset")
    asset_kind = str((link or {}).get("assetKind") or "").strip() or _asset_kind_from_link(url, mime_type)
    preview = _image_preview_from_link(url, title, mime_type)
    payload = {
        "url": url,
        "sourceUrl": url,
        "title": title,
        "mimeType": mime_type,
        "assetKind": asset_kind,
    }
    stream_url = str((link or {}).get("streamUrl") or "").strip()
    drive_file_id = _drive_file_id_from_url(url)
    if not stream_url and drive_file_id and asset_kind != "folder":
        stream_url = f"/api/v1/drive/file/{drive_file_id}"
    if not stream_url and asset_kind == "video":
        stream_url = _preview_image_url(url)
    if stream_url:
        payload["streamUrl"] = stream_url
    if preview:
        preview_payload = dict(preview)
        preview_payload.setdefault("title", title)
        payload["preview"] = preview_payload
    return payload


def _append_unique_links(target: list[dict], links: list[dict] | None) -> None:
    seen = {str((link or {}).get("sourceUrl") or (link or {}).get("url") or "").strip().lower() for link in target}
    for link in links or []:
        clean = str((link or {}).get("sourceUrl") or (link or {}).get("url") or "").strip()
        key = clean.lower()
        if clean and key not in seen:
            target.append(link)
            seen.add(key)


def _collect_drive_asset_prefixes(rows: list[list[object]], columns: list[dict], asset_lookup: dict[str, dict]) -> set[str]:
    prefixes: set[str] = set()
    for row in rows[1:]:
        for column in columns:
            if not _is_asset_column(column.get("header", "")):
                continue
            value = _cell(row, int(column["index"]))
            if not value or _lookup_asset(value, asset_lookup):
                continue
            for match in ASSET_CODE_RE.findall(value):
                upper = match.upper()
                if upper.startswith("M-ED"):
                    prefixes.add("M-ED")
                elif upper.startswith("BG-ST"):
                    prefixes.add("BG-ST")
                elif upper.startswith("DS-HC"):
                    prefixes.add("DS-HC")
                elif upper.startswith("ST"):
                    prefixes.add("ST")
                elif upper.startswith("BG"):
                    prefixes.add("BG")
                elif upper.startswith("HC"):
                    prefixes.add("HC")
    return prefixes


def _augment_asset_lookup_from_drive(
    rows: list[list[object]],
    columns: list[dict],
    asset_lookup: dict[str, dict],
    *,
    cache_key: str,
    drive_service=None,
) -> None:
    prefixes = _collect_drive_asset_prefixes(rows, columns, asset_lookup)
    if not prefixes:
        return

    now = time.time()
    cached = _DRIVE_ASSET_CACHE.get(cache_key)
    if cached and now - cached[0] < DRIVE_ASSET_CACHE_TTL_SECONDS:
        for key, entry in cached[1].items():
            asset_lookup.setdefault(key, entry)
        return

    try:
        service = drive_service or get_drive_service()
    except Exception as exc:
        print(f"[DesignerTaskTracker] Drive asset lookup skipped: {exc}")
        return

    clauses = [f"name contains '{prefix.replace(chr(39), chr(92) + chr(39))}'" for prefix in sorted(prefixes)]
    query = "trashed = false and (" + " or ".join(clauses) + ")"
    found: dict[str, dict] = {}
    page_token = None
    pages = 0
    try:
        while pages < 3:
            pages += 1
            request = service.files().list(
                q=query,
                pageSize=1000,
                pageToken=page_token,
                fields="nextPageToken, files(id, name, mimeType, thumbnailLink, parents)",
                orderBy="folder,name",
                supportsAllDrives=True,
                includeItemsFromAllDrives=True,
            )
            result = request.execute(num_retries=1)
            for item in result.get("files", []) or []:
                entry = _drive_asset_entry(item)
                if not entry:
                    continue
                link = entry.get("link") or {}
                preview = entry.get("preview") or {}
                for key in _asset_lookup_keys(item.get("name"), link.get("url"), preview.get("sourceUrl")):
                    found.setdefault(key, entry)
            page_token = result.get("nextPageToken")
            if not page_token:
                break
    except Exception as exc:
        print(f"[DesignerTaskTracker] Drive asset lookup skipped: {exc}")
        return

    _DRIVE_ASSET_CACHE[cache_key] = (now, found)
    for key, entry in found.items():
        asset_lookup.setdefault(key, entry)


def _merge_dropdown_options(*groups: list[str]) -> list[str]:
    merged: list[str] = []
    seen: set[str] = set()
    for group in groups:
        for raw in group or []:
            value = str(raw or "").strip()
            key = value.lower()
            if value and key not in seen:
                merged.append(value)
                seen.add(key)
    return merged


def _read_one_of_range_options(spreadsheet_id: str, raw_range: str) -> list[str]:
    range_name = (raw_range or "").strip()
    if range_name.startswith("="):
        range_name = range_name[1:].strip()
    if not range_name or "!" not in range_name:
        return []
    try:
        rows = read_sheet_cached(spreadsheet_id, range_name, ttl=300, force_refresh=False)
    except Exception:
        return []
    return [str(cell or "").strip() for row in rows for cell in row if str(cell or "").strip()]


def _validation_condition_options(spreadsheet_id: str, condition: dict) -> list[str]:
    condition_type = condition.get("type")
    values = [str(v.get("userEnteredValue") or "").strip() for v in condition.get("values", [])]
    if condition_type == "ONE_OF_LIST":
        return _merge_dropdown_options(values)
    if condition_type == "ONE_OF_RANGE" and values:
        return _merge_dropdown_options(_read_one_of_range_options(spreadsheet_id, values[0]))
    return []


def _cell_links_from_metadata(cell: dict) -> list[dict]:
    title = str(cell.get("formattedValue") or "").strip()
    links: list[dict] = []
    seen: set[str] = set()

    def add_link(raw_url: object, mime_type: str = "") -> None:
        clean = str(raw_url or "").strip()
        key = clean.lower()
        if not clean or key in seen:
            return
        seen.add(key)
        mime = str(mime_type or "")
        links.append({
            "url": clean,
            "sourceUrl": clean,
            "title": title or _filename_from_url(clean, "Drive link"),
            "mimeType": mime,
            "assetKind": _asset_kind_from_link(clean, mime),
        })

    add_link(cell.get("hyperlink"), "")
    formula_url = _hyperlink_formula_url(((cell.get("userEnteredValue") or {}).get("formulaValue") or ""))
    add_link(formula_url, "")
    for run in cell.get("textFormatRuns", []) or []:
        add_link(((run.get("format") or {}).get("link") or {}).get("uri"), "")
    for run in cell.get("chipRuns", []) or []:
        rich = ((run.get("chip") or {}).get("richLinkProperties") or {})
        add_link(rich.get("uri"), str(rich.get("mimeType") or ""))
    return links


def _cell_link_from_metadata(cell: dict) -> dict | None:
    links = _cell_links_from_metadata(cell)
    return links[0] if links else None
