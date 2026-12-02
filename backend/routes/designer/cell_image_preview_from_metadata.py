# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _cell_image_preview_from_metadata(spreadsheet_id: str, cell: dict) -> dict | None:
    for link in _cell_links_from_metadata(cell):
        preview = _image_preview_from_link(link.get("url", ""), link.get("title", ""), link.get("mimeType", ""))
        if preview:
            return preview
    return None


def _sheet_validation_dropdown_options(spreadsheet_id: str, sheet_name: str) -> tuple[dict[int, list[str]], dict[int, dict[int, list[str]]], dict[int, dict[int, dict]], dict[int, dict[int, dict]], dict[int, dict[int, list[dict]]]]:
    service = _get_service()
    metadata = service.spreadsheets().get(
        spreadsheetId=spreadsheet_id,
        ranges=[_sheet_name_range(sheet_name, "A1:ZZ")],
        includeGridData=True,
        fields="sheets(data(startRow,startColumn,rowData(values(formattedValue,hyperlink,userEnteredValue(formulaValue),textFormatRuns(format(link(uri))),chipRuns(chip(richLinkProperties(uri,mimeType))),dataValidation(condition(type,values(userEnteredValue)))))))",
    ).execute(num_retries=1)
    column_options: dict[int, list[str]] = {}
    cell_options: dict[int, dict[int, list[str]]] = {}
    cell_image_previews: dict[int, dict[int, dict]] = {}
    cell_links: dict[int, dict[int, dict]] = {}
    cell_asset_links: dict[int, dict[int, list[dict]]] = {}
    for sheet in metadata.get("sheets", []):
        for grid in sheet.get("data", []):
            start_row = int(grid.get("startRow") or 0)
            start_col = int(grid.get("startColumn") or 0)
            for row_offset, row_data in enumerate(grid.get("rowData", [])):
                sheet_row = start_row + row_offset + 1
                for col_offset, cell in enumerate(row_data.get("values", [])):
                    col_index = start_col + col_offset
                    validation = cell.get("dataValidation") or {}
                    condition = validation.get("condition") or {}
                    options = _validation_condition_options(spreadsheet_id, condition)
                    if options:
                        column_options[col_index] = _merge_dropdown_options(column_options.get(col_index, []), options)
                        cell_options.setdefault(sheet_row, {})[col_index] = options
                    links = _cell_links_from_metadata(cell)
                    if links:
                        cell_asset_links.setdefault(sheet_row, {})[col_index] = links
                        cell_links.setdefault(sheet_row, {})[col_index] = links[0]
                    preview = _cell_image_preview_from_metadata(spreadsheet_id, cell)
                    if preview:
                        cell_image_previews.setdefault(sheet_row, {})[col_index] = preview
    return column_options, cell_options, cell_image_previews, cell_links, cell_asset_links


def _dropdown_options_by_index(rows: list[list[object]], validation_options: dict[int, list[str]] | None = None) -> dict[int, list[str]]:
    validation_options = validation_options or {}
    if not rows:
        return validation_options
    headers = [_normalized_header(h) for h in rows[0]]
    max_cols = max([len(r) for r in rows] or [len(headers)])
    options: dict[int, list[str]] = {index: values[:] for index, values in validation_options.items() if values}
    for col_index in range(max_cols):
        header = headers[col_index] if col_index < len(headers) else ""
        header_key = header.lower()
        hinted = header_key in TRACKER_SHEET_DROPDOWN_HINTS or "status" in header_key or header_key.endswith(" assigned")
        seen: dict[str, None] = {}
        filled = 0
        disqualified = False
        for row in rows[1:]:
            value = _cell(row, col_index)
            if not value:
                continue
            if len(value) > MAX_OPTION_LENGTH or value.lower().startswith(("http://", "https://")):
                if not hinted:
                    disqualified = True
                    break
                continue
            filled += 1
            seen.setdefault(value, None)
            if len(seen) > MAX_DROPDOWN_OPTIONS:
                disqualified = True
                break
        inferred = sorted(seen.keys(), key=lambda item: item.lower())
        if disqualified or not inferred:
            continue
        if not hinted and filled >= MIN_ROWS_TO_JUDGE_UNIQUENESS and len(seen) == filled:
            continue
        options[col_index] = _merge_dropdown_options(options.get(col_index, []), inferred)
    return options


def _tracker_sheet_columns(rows: list[list[object]], validation_options: dict[int, list[str]] | None = None) -> list[dict]:
    headers = rows[0] if rows else []
    max_cols = max([len(r) for r in rows] or [len(headers)])
    dropdowns = _dropdown_options_by_index(rows, validation_options)
    counts: dict[str, int] = {}
    default_headers = {h.lower() for h in TRACKER_SHEET_DEFAULT_HEADERS}
    columns: list[dict] = []
    for index in range(max_cols):
        header = _normalized_header(headers[index]) if index < len(headers) else ""
        label = header or _column_letter(index)
        base_key = _sheet_column_key(label, index)
        counts[base_key] = counts.get(base_key, 0) + 1
        key = base_key if counts[base_key] == 1 else f"{base_key}_{counts[base_key]}"
        columns.append({
            "key": key,
            "header": label,
            "index": index,
            "letter": _column_letter(index),
            "defaultVisible": label.lower() in default_headers,
            "dropdownOptions": dropdowns.get(index, []),
            "editable": True,
        })
    return columns


def _tracker_sheet_thumbnail(row: list[object], columns: list[dict]) -> str:
    preferred_terms = ("high res", "image", "picture", "pic", "dress", "model", "background", "video")
    preferred = [c for c in columns if any(term in str(c.get("header", "")).lower() for term in preferred_terms)]
    for column in preferred + columns:
        value = _cell(row, int(column["index"]))
        link = _first_link(value)
        if link:
            return link
    return ""


def _find_tracker_sheet_row(
    rows: list[list[object]],
    sheet_row_id: int | None,
    task_id: str | None,
    item_label: str | None = None,
) -> tuple[int, list[object]] | None:
    candidates = [value.strip().lower() for value in [task_id or "", item_label or ""] if value and value.strip()]
    if candidates:
        for row_num, row in enumerate(rows[1:], start=2):
            row_values = [_cell(row, index).lower() for index in range(len(row))]
            filenames = [_filename_from_url(value, "").lower() for value in row_values if value.startswith("http")]
            for candidate in candidates:
                if _cell(row, 0).lower() == candidate:
                    return row_num, row
                if candidate in row_values or candidate in filenames:
                    return row_num, row
        return None

    if sheet_row_id and sheet_row_id >= 2:
        index = sheet_row_id - 1
        if 0 <= index < len(rows):
            return sheet_row_id, rows[index]
    return None


def _tracker_sheet_row_payload(
    row_number: int,
    row: list[object],
    columns: list[dict],
    cell_validation_options: dict[int, dict[int, list[str]]] | None = None,
    cell_image_previews: dict[int, dict[int, dict]] | None = None,
    cell_links: dict[int, dict[int, dict]] | None = None,
    cell_asset_links: dict[int, dict[int, list[dict]]] | None = None,
    asset_lookup: dict[str, dict] | None = None,
) -> dict:
    cells = {column["key"]: _cell(row, int(column["index"])) for column in columns}
    row_validation = (cell_validation_options or {}).get(row_number, {})
    row_previews = (cell_image_previews or {}).get(row_number, {})
    row_links = (cell_links or {}).get(row_number, {})
    row_asset_links = (cell_asset_links or {}).get(row_number, {})
    cell_dropdown_options = {
        column["key"]: row_validation.get(int(column["index"]), [])
        for column in columns
        if row_validation.get(int(column["index"]), [])
    }
    cell_image_preview_payload: dict[str, dict] = {}
    cell_link_payload: dict[str, dict] = {}
    cell_asset_payload: dict[str, list[dict]] = {}
    for column in columns:
        column_index = int(column["index"])
        value = _cell(row, column_index)
        link_candidates: list[dict] = []
        _append_unique_links(link_candidates, row_asset_links.get(column_index, []))
        _append_unique_links(link_candidates, _raw_links_from_value(value, value or column["header"]))
        link = row_links.get(column_index) or (link_candidates[0] if link_candidates else None)
        preview = row_previews.get(column_index) or _cell_preview_from_value(value, column["header"])
        if _is_asset_column(column.get("header", "")) and (not link or not preview):
            resolved = _lookup_asset(value, asset_lookup)
            if resolved:
                link = link or resolved.get("link")
                preview = preview or resolved.get("preview")
                if resolved.get("link"):
                    _append_unique_links(link_candidates, [resolved.get("link")])
        if link:
            _append_unique_links(link_candidates, [link])
            link_payload = dict(link)
            link_payload.setdefault("assetKind", _asset_kind_from_link(link_payload.get("url", ""), link_payload.get("mimeType", "")))
            cell_link_payload[column["key"]] = link_payload
        if preview:
            preview_payload = dict(preview)
            preview_payload.setdefault("title", value or column["header"])
            cell_image_preview_payload[column["key"]] = preview_payload
            preview_source = preview_payload.get("sourceUrl") or preview_payload.get("url")
            if preview_source:
                _append_unique_links(link_candidates, [{
                    "url": preview_source,
                    "sourceUrl": preview_source,
                    "title": preview_payload.get("title") or value or column["header"],
                    "mimeType": "image/*",
                    "assetKind": "image",
                }])
        assets: list[dict] = []
        seen_assets: set[str] = set()
        for candidate in link_candidates:
            asset = _asset_payload_from_link(candidate, value or column["header"])
            if not asset:
                continue
            asset_key = str(asset.get("sourceUrl") or asset.get("url") or "").lower()
            if asset_key in seen_assets:
                continue
            seen_assets.add(asset_key)
            assets.append(asset)
        if assets:
            cell_asset_payload[column["key"]] = assets
    thumbnail = _tracker_sheet_thumbnail(row, columns)
    if not thumbnail and cell_image_preview_payload:
        thumbnail = next(iter(cell_image_preview_payload.values())).get("url", "")
    return {
        "rowNumber": row_number,
        "taskId": cells.get("task_id", "") or _cell(row, 0),
        "cells": cells,
        "values": [_cell(row, int(column["index"])) for column in columns],
        "thumbnail": thumbnail,
        "cellDropdownOptions": cell_dropdown_options,
        "cellImagePreviews": cell_image_preview_payload,
        "cellLinks": cell_link_payload,
        "cellAssets": cell_asset_payload,
    }


def _designer_task_tracker_sheet_payload(
    connection_key: str,
    sheet_row_id: int | None,
    task_id: str | None,
    item_label: str | None = None,
    *,
    all_rows: bool = False,
    limit: int = 100,
    drive_service=None,
) -> dict:
    source = _designer_connected_sheet(connection_key)
    range_name = _sheet_name_range(source["sheet_name"], "A1:ZZ")
    try:
        rows = read_sheet_cached(source["spreadsheet_id"], range_name, ttl=15, force_refresh=True)
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not read Designer task tracker sheet. Share the sheet with the app service account as Editor. {exc}",
        )
    if not rows:
        raise HTTPException(status_code=404, detail="Designer task tracker sheet is empty.")
    if len(rows) < 2:
        raise HTTPException(status_code=404, detail="Designer task tracker sheet has headers but no task rows.")

    try:
        validation_options, cell_validation_options, cell_image_previews, cell_links, cell_asset_links = _sheet_validation_dropdown_options(source["spreadsheet_id"], source["sheet_name"])
    except Exception as exc:
        print(f"[DesignerTaskTracker] Sheet metadata lookup skipped: {exc}")
        validation_options = {}
        cell_validation_options = {}
        cell_image_previews = {}
        cell_links = {}
        cell_asset_links = {}
    columns = _tracker_sheet_columns(rows, validation_options)
    asset_lookup = _build_asset_lookup(rows, columns, cell_image_previews, cell_links)
    _augment_asset_lookup_from_drive(rows, columns, asset_lookup, cache_key=connection_key, drive_service=drive_service)
    matched = _find_tracker_sheet_row(rows, sheet_row_id, task_id, item_label)
    data_rows: list[tuple[int, list[object]]]
    match_status = "all" if all_rows else "matched"
    match_message = ""

    if all_rows:
        data_rows = list(enumerate(rows[1:], start=2))
    elif matched:
        data_rows = [matched]
    else:
        data_rows = list(enumerate(rows[1:], start=2))
        match_status = "fallback"
        match_message = "No exact row matched this popup task, so showing the configured tracker sheet. Use search to find the Task ID."

    if limit > 0:
        data_rows = data_rows[:limit]

    default_keys = [column["key"] for column in columns if column.get("defaultVisible")]
    if not default_keys:
        default_keys = [column["key"] for column in columns[: min(12, len(columns))]]

    return {
        "source": {
            "spreadsheet_id": source["spreadsheet_id"],
            "sheet_name": source["sheet_name"],
            "gid": source["gid"],
            "sheet_url": source["sheet_url"],
        },
        "columns": columns,
        "rows": [_tracker_sheet_row_payload(row_number, row, columns, cell_validation_options, cell_image_previews, cell_links, cell_asset_links, asset_lookup) for row_number, row in data_rows],
        "totalRows": max(0, len(rows) - 1),
        "visibleDefaultColumns": default_keys,
        "dropdownOptions": {column["key"]: column.get("dropdownOptions", []) for column in columns if column.get("dropdownOptions")},
        "selectedRowNumber": matched[0] if matched else None,
        "matchStatus": match_status,
        "matchMessage": match_message,
    }


@router.get("/sheet-options")
def designer_sheet_options(
    connectionKey: str = Query(...),
    user: dict = Depends(_require_designer_sheet_options),
):
    """Dropdown options sourced live from the connected Google Sheet.

    Keeps the "everything comes from a Google Sheet" rule: nothing is hardcoded,
    so new values added in the sheet show up in the dashboard automatically.
    """
    _resolve_folder_for_connection(connectionKey, "", user, for_write=False)
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT sheet_url, sheet_name
            FROM designer_sheets
            WHERE connection_key = ? AND source_type = 'google_sheet' AND sheet_url IS NOT NULL
            ORDER BY id DESC
            LIMIT 1
            """,
            (connectionKey,),
        ).fetchone()
    if not row:
        return {"sheetName": None, "columns": []}
    try:
        _, sheet_name, rows = _read_google_sheet_rows(row["sheet_url"], int(user.get("id") or 0))
    except HTTPException:
        # Sheet unreachable (permissions/deleted) — the modal just shows no dropdowns.
        return {"sheetName": row["sheet_name"], "columns": []}
    return {"sheetName": sheet_name, "columns": _extract_dropdown_columns(rows)}




@router.get("/task-tracker")
async def get_designer_task_tracker(
    connectionKey: str = Query(...),
    sheetRowId: int | None = Query(None),
    taskId: str = "",
    itemLabel: str = "",
    user: dict = Depends(require_section(["drive", "designer", "task_tracker"])),
):
    _resolve_folder_for_connection(connectionKey, "", user, for_write=False)
    return _designer_task_tracker_payload(connectionKey, sheetRowId, taskId or None, itemLabel or None)


@router.patch("/task-tracker/cell")
async def update_designer_task_tracker_cell(
    req: DesignerTrackerCellUpdate,
    user: dict = Depends(require_section(["drive", "designer", "task_tracker"], need_edit=True)),
):
    if req.field not in DESIGNER_TRACKER_FIELDS:
        raise HTTPException(status_code=400, detail=f"Unsupported Designer tracker field: {req.field}")
    _, drive_service = _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    source = _designer_connected_sheet(req.connectionKey)
    range_name = f"'{source['sheet_name']}'!A1:AC"
    try:
        rows = read_sheet_cached(source["spreadsheet_id"], range_name, ttl=15, force_refresh=True)
        actual_row, _ = _find_tracker_row(rows, req.sheetRowId, req.taskId, None)
        column_index = int(DESIGNER_TRACKER_FIELDS[req.field]["column"])
        cell_range = f"'{source['sheet_name']}'!{_column_letter(column_index)}{actual_row}"
        write_sheet(source["spreadsheet_id"], cell_range, [[req.value]], value_input_option="RAW")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not update Designer task tracker sheet. Share the sheet with the app service account as Editor. {exc}",
        )
    return _designer_task_tracker_payload(req.connectionKey, actual_row, req.taskId, None)

@router.get("/task-tracker/sheet")
async def get_designer_task_tracker_sheet(
    connectionKey: str = Query(...),
    sheetRowId: int | None = Query(None),
    taskId: str = "",
    itemLabel: str = "",
    allRows: bool = False,
    limit: int = Query(100, ge=1, le=500),
    user: dict = Depends(_require_designer_sheet_read),
):
    _, drive_service = _resolve_folder_for_connection(connectionKey, "", user, for_write=False)
    return _designer_task_tracker_sheet_payload(
        connectionKey,
        sheetRowId,
        taskId or None,
        itemLabel or None,
        all_rows=allRows,
        limit=limit,
        drive_service=drive_service,
    )


@router.patch("/task-tracker/sheet/cell")
async def update_designer_task_tracker_sheet_cell(
    req: DesignerTrackerSheetCellUpdate,
    user: dict = Depends(require_section(["drive", "designer", "task_tracker"], need_edit=True)),
):
    if req.rowNumber < 2:
        raise HTTPException(status_code=400, detail="Choose a task data row, not the header row.")
    _, drive_service = _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    source = _designer_connected_sheet(req.connectionKey)
    range_name = _sheet_name_range(source["sheet_name"], "A1:ZZ")
    try:
        rows = read_sheet_cached(source["spreadsheet_id"], range_name, ttl=15, force_refresh=True)
        try:
            validation_options, _, _, _, _ = _sheet_validation_dropdown_options(source["spreadsheet_id"], source["sheet_name"])
        except Exception:
            validation_options = {}
        columns = _tracker_sheet_columns(rows, validation_options)
        if req.rowNumber > len(rows):
            raise HTTPException(status_code=404, detail=f"Sheet row {req.rowNumber} was not found.")
        column = None
        if req.columnIndex is not None:
            column = next((c for c in columns if int(c["index"]) == int(req.columnIndex)), None)
        if column is None and req.columnKey:
            column = next((c for c in columns if c["key"] == req.columnKey), None)
        if column is None:
            raise HTTPException(status_code=400, detail="Choose a valid sheet column to update.")
        cell_range = _sheet_name_range(source["sheet_name"], f"{column['letter']}{req.rowNumber}")
        write_sheet(source["spreadsheet_id"], cell_range, [[req.value]], value_input_option="RAW")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not update Designer task tracker sheet. Share the sheet with the app service account as Editor. {exc}",
        )
    return _designer_task_tracker_sheet_payload(
        req.connectionKey,
        req.rowNumber,
        None,
        None,
        all_rows=False,
        limit=1,
        drive_service=drive_service,
    )





@router.delete("/task-tracker/sheet/row")
async def delete_designer_task_tracker_sheet_row(
    req: DesignerTrackerSheetDeleteRow,
    user: dict = Depends(require_section(["drive", "designer", "task_tracker"], need_edit=True)),
):
    if req.rowNumber < 2:
        raise HTTPException(status_code=400, detail="Cannot delete the header row.")
    _, drive_service = _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    source = _designer_connected_sheet(req.connectionKey)
    try:
        sheet_id = source["gid"]
        if sheet_id is None:
            sheet_id = get_sheet_id_by_title(source["spreadsheet_id"], source["sheet_name"])
        if sheet_id is None:
            raise HTTPException(status_code=404, detail="Could not determine sheet GID.")
            
        delete_request = {
            "deleteDimension": {
                "range": {
                    "sheetId": sheet_id,
                    "dimension": "ROWS",
                    "startIndex": req.rowNumber - 1,
                    "endIndex": req.rowNumber,
                }
            }
        }
        
        batch_update(source["spreadsheet_id"], [delete_request])
        
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not delete row from Designer task tracker sheet. {exc}",
        )
        
    return _designer_task_tracker_sheet_payload(
        req.connectionKey,
        None,
        None,
        None,
        all_rows=True,
        limit=250,
        drive_service=drive_service,
    )





@router.patch("/task-tracker/sheet/column")
async def rename_designer_task_tracker_sheet_column(
    req: DesignerTrackerSheetRenameColumn,
    user: dict = Depends(require_section(["drive", "designer", "task_tracker"], need_edit=True)),
):
    name = (req.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty.")
    if req.columnIndex < 0:
        raise HTTPException(status_code=400, detail="Invalid column index.")
    _, drive_service = _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    source = _designer_connected_sheet(req.connectionKey)
    range_name = _sheet_name_range(source["sheet_name"], "A1:ZZ")
    try:
        rows = read_sheet_cached(source["spreadsheet_id"], range_name, ttl=15, force_refresh=True)
        if not rows:
            raise HTTPException(status_code=404, detail="Sheet is empty or has no headers.")
        columns = _tracker_sheet_columns(rows)
        if req.columnIndex >= len(columns):
            raise HTTPException(status_code=404, detail=f"Sheet column {req.columnIndex} was not found.")
        col_letter = _column_letter(req.columnIndex)
        cell_range = _sheet_name_range(source["sheet_name"], f"{col_letter}1")
        write_sheet(source["spreadsheet_id"], cell_range, [[name]], value_input_option="RAW")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not rename column in Designer task tracker sheet. {exc}",
        )
    return _designer_task_tracker_sheet_payload(
        req.connectionKey,
        None,
        None,
        None,
        all_rows=True,
        limit=250,
        drive_service=drive_service,
    )


@router.delete("/task-tracker/sheet/column")
async def delete_designer_task_tracker_sheet_column(
    req: DesignerTrackerSheetDeleteColumn,
    user: dict = Depends(require_section(["drive", "designer", "task_tracker"], need_edit=True)),
):
    if req.columnIndex < 0:
        raise HTTPException(status_code=400, detail="Invalid column index.")
    _, drive_service = _resolve_folder_for_connection(req.connectionKey, "", user, for_write=True)
    source = _designer_connected_sheet(req.connectionKey)
    range_name = _sheet_name_range(source["sheet_name"], "A1:ZZ")
    try:
        rows = read_sheet_cached(source["spreadsheet_id"], range_name, ttl=15, force_refresh=True)
        if not rows:
            raise HTTPException(status_code=404, detail="Sheet is empty or has no headers.")
        columns = _tracker_sheet_columns(rows)
        if req.columnIndex >= len(columns):
            raise HTTPException(status_code=404, detail=f"Sheet column {req.columnIndex} was not found.")
        sheet_id = source["gid"]
        if sheet_id is None:
            sheet_id = get_sheet_id_by_title(source["spreadsheet_id"], source["sheet_name"])
        if sheet_id is None:
            raise HTTPException(status_code=404, detail="Could not determine sheet GID.")
        delete_request = {
            "deleteDimension": {
                "range": {
                    "sheetId": sheet_id,
                    "dimension": "COLUMNS",
                    "startIndex": req.columnIndex,
                    "endIndex": req.columnIndex + 1,
                }
            }
        }
        batch_update(source["spreadsheet_id"], [delete_request])
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not delete column from Designer task tracker sheet. {exc}",
        )
    return _designer_task_tracker_sheet_payload(
        req.connectionKey,
        None,
        None,
        None,
        all_rows=True,
        limit=250,
        drive_service=drive_service,
    )



# ── PDP PROCESS images by SKU (logic lives in services/designer_pdp.py) ──

@router.get("/images")
def list_designer_images(
    connectionKey: str = Query(...),
    search: str = "",
    limit: int = Query(100, ge=1, le=500),
    user: dict = Depends(_require_designer_images("can_feature_des_images_sheet")),
):
    _resolve_folder_for_connection(connectionKey, "", user, for_write=False)
    needle = f"%{search.strip().lower()}%"
    params: tuple[object, ...]
    where = "ds.connection_key = ?"
    params = (connectionKey,)
    if search.strip():
        where += """
            AND (
                lower(di.image_url) LIKE ?
                OR CAST(di.row_number AS TEXT) LIKE ?
                OR lower(coalesce(di.sku, '')) LIKE ?
            )
        """
        params = (connectionKey, needle, f"%{search.strip()}%", needle)
    with get_db() as conn:
        rows = conn.execute(
            f"""
            SELECT di.id, di.sheet_id, di.image_url, di.row_number, di.drive_file_id, di.sku, di.source_file_id,
                   ds.sheet_name, ds.connection_key, ds.source_type, ds.spreadsheet_id, ds.sheet_url
            FROM designer_images di
            JOIN designer_sheets ds ON ds.id = di.sheet_id
            WHERE {where}
            ORDER BY CASE WHEN di.sku IS NULL THEN 1 ELSE 0 END, di.row_number, di.id
            LIMIT ?
            """,
            (*params, limit),
        ).fetchall()
    return [
        {
            "id": int(r["id"]),
            "sheetId": int(r["sheet_id"]),
            "imageUrl": r["image_url"],
            "rowNumber": int(r["row_number"]),
            "driveFileId": r["drive_file_id"],
            "sheetName": r["sheet_name"],
            "connectionKey": r["connection_key"],
            "sourceType": r["source_type"],
            "spreadsheetId": r["spreadsheet_id"],
            "sheetUrl": r["sheet_url"],
            "filename": _filename_from_url(r["image_url"], f"row-{r['row_number']}.png"),
            "sku": r["sku"],
        }
        for r in rows
    ]


@router.get("/images/{image_id}/content")
def designer_image_content(
    image_id: int,
    size: str = Query("", pattern="^(|thumb)$"),
    user: dict = Depends(_require_designer_image_content),
):
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT di.image_url, di.drive_file_id, di.source_file_id, ds.connection_key
            FROM designer_images di
            JOIN designer_sheets ds ON ds.id = di.sheet_id
            WHERE di.id = ?
            """,
            (image_id,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Designer image not found")
    _, service = _resolve_folder_for_connection(row["connection_key"], "", user, for_write=False)
    if row["drive_file_id"]:
        content, mime_type = get_file_bytes(row["drive_file_id"], service=service)
        return Response(content=content, media_type=mime_type)
    if row["source_file_id"]:
        if size == "thumb":
            try:
                meta = service.files().get(fileId=row["source_file_id"], fields="thumbnailLink", supportsAllDrives=True).execute()
                link = str(meta.get("thumbnailLink") or "")
                if link:
                    thumb = requests.get(re.sub(r"=s\d+$", "=s600", link), timeout=20)
                    if thumb.ok:
                        return Response(content=thumb.content, media_type=thumb.headers.get("content-type", "image/jpeg"),
                                        headers={"Cache-Control": "private, max-age=3600"})
            except HttpError:
                pass  # fall back to the full image
        content, mime_type = get_file_bytes(row["source_file_id"], service=service)
        return Response(content=content, media_type=mime_type, headers={"Cache-Control": "private, max-age=3600"})
    try:
        resp = requests.get(row["image_url"], timeout=20)
        resp.raise_for_status()
        return Response(content=resp.content, media_type=resp.headers.get("content-type", "image/jpeg"))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not download image URL: {exc}")


@router.put("/images/{image_id}/drive-file")
def update_designer_image_drive_file(
    image_id: int,
    req: DesignerImageDriveLinkRequest,
    user: dict = Depends(_require_designer_images("can_feature_des_image_save", need_edit=True)),
):
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT ds.connection_key
            FROM designer_images di
            JOIN designer_sheets ds ON ds.id = di.sheet_id
            WHERE di.id = ?
            """,
            (image_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Designer image not found")
        _resolve_folder_for_connection(row["connection_key"], "", user, for_write=True)
        conn.execute(
            "UPDATE designer_images SET drive_file_id = ? WHERE id = ?",
            (req.driveFileId.strip(), image_id),
        )
    return {"ok": True, "id": image_id, "driveFileId": req.driveFileId.strip()}
