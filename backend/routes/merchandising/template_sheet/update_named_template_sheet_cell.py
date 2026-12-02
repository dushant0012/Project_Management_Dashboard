# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


@router.put("/{sheet_key}/cell")
def update_named_template_sheet_cell(
    sheet_key: str,
    data: CellUpdate,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "edit_cells")
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot edit header row")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        while len(raw_data) <= data.sheet_row - 1:
            raw_data.append([])
        while len(raw_data[data.sheet_row - 1]) <= data.col_index:
            raw_data[data.sheet_row - 1].append("")
        raw_data[data.sheet_row - 1][data.col_index] = str(data.value)
        _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True, "cell": f"{sheet_name}!{_col_letter(data.col_index)}{data.sheet_row}", "value": data.value}
    _validate_alt_tag_targets(config, spreadsheet_id, sheet_name, user, [(data.sheet_row, data.col_index)])
    col_letter = _col_letter(data.col_index)
    cell_range = f"'{sheet_name}'!{col_letter}{data.sheet_row}"
    # Preserve workflow input exactly, including leading zeroes and formula-like text.
    is_workflow_input = sheet_key == "viktor_logs" and sheet_name == "Dashboard" and data.col_index == 4
    value_input_option = "RAW" if is_workflow_input else "USER_ENTERED"
    try:
        write_sheet(spreadsheet_id, cell_range, [[str(data.value)]], value_input_option=value_input_option)
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to write cell: {e}")
    return {"ok": True, "cell": cell_range, "value": data.value}


@router.post("/{sheet_key}/row")
def add_named_template_sheet_row(
    sheet_key: str,
    data: RowAdd,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "add_rows")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        if data.sheet_row is not None and data.sheet_row >= 2:
            raw_data.insert(min(data.sheet_row - 1, len(raw_data)), list(data.values))
        else:
            raw_data.append(list(data.values))
        _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True}
    _validate_alt_tag_targets(config, spreadsheet_id, sheet_name, user,
                              [(data.sheet_row, index) for index in range(len(data.values))], creating=True)
    if config.key == "alt_tag" and data.sheet_row is not None:
        if data.sheet_row < 2:
            raise HTTPException(status_code=400, detail="Cannot edit the header row")
        # Preserve the UI's selected blank-row position and touch only supplied
        # nonempty cells. Sheets does not offer atomic compare-and-write here.
        updates = [
            {"range": f"'{sheet_name}'!{_col_letter(index)}{data.sheet_row}", "values": [[value]]}
            for index, value in enumerate(data.values) if str(value).strip()
        ]
        try:
            if updates:
                batch_write_cells(spreadsheet_id, updates)
                _invalidate_named_sheet_caches(config)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Failed to create row: {exc}")
        return {"ok": True, "sheet_row": data.sheet_row}
    try:
        append_sheet_rows(spreadsheet_id, f"'{sheet_name}'!{config.append_range}", [data.values])
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to append row: {e}")
    return {"ok": True}


@router.post("/{sheet_key}/column")
def add_named_template_sheet_column(
    sheet_key: str,
    data: ColumnAdd,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "add_columns")
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        col_index = max((len(row) for row in raw_data), default=0)
        if not raw_data:
            raw_data.append([])
        while len(raw_data[0]) <= col_index:
            raw_data[0].append("")
        raw_data[0][col_index] = name
        _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True, "column": name, "cell": f"{sheet_name}!{_col_letter(col_index)}1", "col_index": col_index, "letter": _col_letter(col_index)}
    try:
        raw_headers = read_sheet(spreadsheet_id, f"'{sheet_name}'!1:1")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read sheet headers: {e}")
    col_index = max(len(raw_headers[0]) if raw_headers and raw_headers[0] else 0, config.min_append_col_index)
    col_letter = _col_letter(col_index)
    cell_range = f"'{sheet_name}'!{col_letter}1"
    try:
        _ensure_sheet_column_capacity(spreadsheet_id, gid, col_index)
        write_sheet(spreadsheet_id, cell_range, [[name]], value_input_option="RAW")
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add column header: {e}")
    return {"ok": True, "column": name, "cell": cell_range, "col_index": col_index, "letter": col_letter}


@router.delete("/{sheet_key}/row/{sheet_row}")
def delete_named_template_sheet_row(
    sheet_key: str,
    sheet_row: int,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "delete_rows")
    if sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot delete header row")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        if sheet_row - 1 < len(raw_data):
            raw_data.pop(sheet_row - 1)
            _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True}
    request_body = {"deleteDimension": {"range": {"sheetId": gid, "dimension": "ROWS", "startIndex": sheet_row - 1, "endIndex": sheet_row}}}
    try:
        batch_update(spreadsheet_id, [request_body])
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete row: {e}")
    return {"ok": True}


@router.delete("/{sheet_key}/column/{col_index}")
def delete_named_template_sheet_column(
    sheet_key: str,
    col_index: int,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "delete_columns")
    if col_index < 0:
        raise HTTPException(status_code=400, detail="Invalid column index")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        for row in raw_data:
            if col_index < len(row):
                row.pop(col_index)
        _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True}
    request_body = {"deleteDimension": {"range": {"sheetId": gid, "dimension": "COLUMNS", "startIndex": col_index, "endIndex": col_index + 1}}}
    try:
        batch_update(spreadsheet_id, [request_body])
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete column: {e}")
    return {"ok": True}


@router.put("/{sheet_key}/column")
def update_named_template_sheet_column(
    sheet_key: str,
    data: ColumnUpdate,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "edit_columns")
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name cannot be empty")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        if not raw_data:
            raw_data.append([])
        while len(raw_data[0]) <= data.col_index:
            raw_data[0].append("")
        raw_data[0][data.col_index] = name
        _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True}
    col_letter = _col_letter(data.col_index)
    cell_range = f"'{sheet_name}'!{col_letter}1"
    try:
        write_sheet(spreadsheet_id, cell_range, [[name]])
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update column header: {e}")
    return {"ok": True}


@router.put("/{sheet_key}/batch-update")
def batch_update_named_template_sheet(
    sheet_key: str,
    data: BatchCellUpdate,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "edit_cells")
    if not data.updates:
        return {"ok": True, "count": 0}

    for item in data.updates:
        if item.sheet_row < 2:
            raise HTTPException(status_code=400, detail="Cannot edit header row")

    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if _is_ecommerce_sheet(sheet_key):
        raw_data = _ecommerce_cache_data(sheet_key, spreadsheet_id, sheet_name)
        for item in data.updates:
            while len(raw_data) <= item.sheet_row - 1:
                raw_data.append([])
            while len(raw_data[item.sheet_row - 1]) <= item.col_index:
                raw_data[item.sheet_row - 1].append("")
            raw_data[item.sheet_row - 1][item.col_index] = str(item.value)
        _save_ecommerce_cache(sheet_key, spreadsheet_id, sheet_name, raw_data)
        return {"ok": True, "count": len(data.updates)}
    _validate_alt_tag_targets(config, spreadsheet_id, sheet_name, user,
                              [(item.sheet_row, item.col_index) for item in data.updates])

    # Prepare batch data
    batch_data = []
    for item in data.updates:
        col_letter = _col_letter(item.col_index)
        cell_range = f"'{sheet_name}'!{col_letter}{item.sheet_row}"
        batch_data.append({
            "range": cell_range,
            "values": [[str(item.value)]]
        })

    try:
        batch_write_cells(spreadsheet_id, batch_data)
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to batch write cells: {e}")

    return {"ok": True, "count": len(data.updates)}


@router.post("/{sheet_key}/run-workflow")
def run_named_template_sheet_workflow(
    sheet_key: str,
    data: WorkflowRunRequest,
    tab: str | None = None,
    user: dict = Depends(get_current_user),
):
    _enforce_alt_tag_feature(sheet_key, user, "edit_cells")
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Cannot edit header row")
    config, spreadsheet_id, gid, sheet_name = _resolve_named_sheet(sheet_key, tab)
    _check_named_access(config, user, need_edit=True)
    if sheet_key == "viktor_logs":
        from services.dashboard_features import enforce_dashboard_feature
        enforce_dashboard_feature(user, "viktor_logs", "can_feature_viktor_run")
    _validate_alt_tag_targets(config, spreadsheet_id, sheet_name, user,
                              [(data.sheet_row, index) for index in (4, 5, 6)])

    if sheet_key == "viktor_logs":
        if sheet_name != "Dashboard":
            raise HTTPException(status_code=400, detail="Viktor workflows must run from the Dashboard tab.")
        from services.viktor_workflow import start_workflow
        try:
            _invalidate_named_sheet_caches(config)
            execution = start_workflow(spreadsheet_id, data.sheet_row, data.input_value, data.custom_changes)
            _invalidate_named_sheet_caches(config)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Unable to start the workflow: {exc}")
        return {
            "ok": True, "sheet_row": data.sheet_row, "input_value": data.input_value,
            "custom_changes": data.custom_changes, "run_it": True, **execution,
        }

    col_e = _col_letter(4)  # Column E (Input Value)
    col_f = _col_letter(5)  # Column F (Custom changes)
    col_g = _col_letter(6)  # Column G (Run it)

    batch_data = [
        {"range": f"'{sheet_name}'!{col_e}{data.sheet_row}", "values": [[str(data.input_value)]]},
        {"range": f"'{sheet_name}'!{col_f}{data.sheet_row}", "values": [[str(data.custom_changes)]]},
        {"range": f"'{sheet_name}'!{col_g}{data.sheet_row}", "values": [["TRUE"]]},
    ]

    try:
        batch_write_cells(spreadsheet_id, batch_data)
        _invalidate_named_sheet_caches(config)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to trigger workflow: {e}")

    return {"ok": True, "sheet_row": data.sheet_row, "input_value": data.input_value, "custom_changes": data.custom_changes, "run_it": True}


@router.get("/viktor_logs/process-log")
def get_viktor_process_log(
    run_id: str | None = Query(None),
    request_id: str | None = Query(None),
    dashboard_row: int | None = Query(None, alias="dashboard_row", ge=2),
    sheet_row: int | None = Query(None, alias="sheet_row", ge=2),
    since: str | None = Query(None),
    request_input: str | None = Query(None),
    exclude_run_ids: str | None = Query(None),
    allow_ambiguous: bool = Query(False),
    user: dict = Depends(get_current_user),
):
    from services.viktor_process_log import get_process_log
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user)

    target_row = dashboard_row if dashboard_row is not None else sheet_row
    return get_process_log(
        run_id=run_id,
        request_id=request_id,
        dashboard_row=target_row,
        since=since,
        request_input=request_input,
        allow_ambiguous=allow_ambiguous,
        exclude_run_ids=[value for value in (exclude_run_ids or "").split(",") if value],
    )


class ProcessLogApproveBody(BaseModel):
    run_id: str
    sheet_row: Optional[int] = None


@router.post("/viktor_logs/process-log/approve")
def approve_viktor_process_log(
    body: ProcessLogApproveBody,
    user: dict = Depends(get_current_user),
):
    """Write TRUE to Column H (5. Approval Received) of the matching Process Logs row."""
    from services.viktor_process_log import fetch_process_log_rows
    config, spreadsheet_id, _gid, sheet_name = _resolve_named_sheet("viktor_logs", "Process Logs")
    _check_named_access(config, user)

    # Find the target sheet row
    target_sheet_row: int | None = body.sheet_row
    if not target_sheet_row and body.run_id:
        rows = fetch_process_log_rows()
        for row in rows:
            if row["run_id"].strip().casefold() == body.run_id.strip().casefold():
                target_sheet_row = row.get("sheet_row")
                break

    if not target_sheet_row:
        raise HTTPException(status_code=404, detail=f"Process Log run '{body.run_id}' not found.")

    # Column H = index 7 = "5. Approval Received" → write TRUE
    col_letter = "H"
    cell_ref = f"'{sheet_name}'!{col_letter}{target_sheet_row}"
    write_sheet(spreadsheet_id, cell_ref, [["TRUE"]], value_input_option="USER_ENTERED")

    return {"ok": True, "approved": True, "sheet_row": target_sheet_row, "run_id": body.run_id}


@router.get("/viktor_logs/workflow-example/{sheet_row}")
def get_viktor_workflow_example(
    sheet_row: int,
    user: dict = Depends(get_current_user),
):
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user)
    record = _viktor_example_images().get(str(sheet_row))
    return {"image": record}


@router.post("/viktor_logs/workflow-example/{sheet_row}")
async def upload_viktor_workflow_example(
    sheet_row: int,
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    if sheet_row < 2:
        raise HTTPException(status_code=400, detail="Invalid workflow row")
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user, need_edit=True)
    content = await file.read(_MAX_VIKTOR_EXAMPLE_IMAGE_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="The selected image is empty.")
    if len(content) > _MAX_VIKTOR_EXAMPLE_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Example images must be 8 MB or smaller.")
    signatures = {
        "image/png": (b"\x89PNG\r\n\x1a\n", ".png"),
        "image/jpeg": (b"\xff\xd8\xff", ".jpg"),
        "image/webp": (b"RIFF", ".webp"),
        "image/gif": (b"GIF8", ".gif"),
    }
    mime = str(file.content_type or "").casefold()
    signature = signatures.get(mime)
    valid = bool(signature and content.startswith(signature[0]))
    if mime == "image/webp":
        valid = valid and len(content) >= 12 and content[8:12] == b"WEBP"
    if not valid:
        raise HTTPException(status_code=400, detail="Upload a valid PNG, JPG, WebP, or GIF image.")

    stored_name = f"row-{sheet_row}-{uuid.uuid4().hex[:10]}{signature[1]}"
    record = {
        "url": f"/uploads/viktor-workflow-examples/{stored_name}",
        "filename": Path(file.filename or "example image").name,
        "stored_name": stored_name,
        "mime_type": mime,
        "byte_size": len(content),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": str(user.get("name") or user.get("email") or "User"),
    }
    with registry_lock(_VIKTOR_EXAMPLE_IMAGE_REGISTRY):
        records = _viktor_example_images()
        previous_name = Path(str((records.get(str(sheet_row)) or {}).get("stored_name", ""))).name
        _VIKTOR_EXAMPLE_IMAGE_DIR.mkdir(parents=True, exist_ok=True)
        image_path = _VIKTOR_EXAMPLE_IMAGE_DIR / stored_name
        image_path.write_bytes(content)
        records[str(sheet_row)] = record
        try:
            _save_viktor_example_images(records)
        except Exception:
            discard_unreferenced_asset(image_path)
            raise
        if previous_name and previous_name != stored_name:
            discard_unreferenced_asset(_VIKTOR_EXAMPLE_IMAGE_DIR / previous_name)
    return {"ok": True, "image": record}


@router.delete("/viktor_logs/workflow-example/{sheet_row}")
def delete_viktor_workflow_example(
    sheet_row: int,
    user: dict = Depends(get_current_user),
):
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user, need_edit=True)
    with registry_lock(_VIKTOR_EXAMPLE_IMAGE_REGISTRY):
        records = _viktor_example_images()
        record = records.pop(str(sheet_row), None)
        if record:
            _save_viktor_example_images(records)
            stored_name = Path(str(record.get("stored_name", ""))).name
            if stored_name:
                discard_unreferenced_asset(_VIKTOR_EXAMPLE_IMAGE_DIR / stored_name)
    return {"ok": True}


@router.post("/viktor_logs/workflow-input-file/{sheet_row}")
async def upload_viktor_workflow_input_file(
    sheet_row: int,
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    if sheet_row < 2:
        raise HTTPException(status_code=400, detail="Invalid workflow row")
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user, need_edit=True)
    max_bytes = 15 * 1024 * 1024
    content = await file.read(max_bytes + 1)
    if not content:
        raise HTTPException(status_code=400, detail="The selected file is empty.")
    if len(content) > max_bytes:
        raise HTTPException(status_code=413, detail="Input files must be 15 MB or smaller.")

    original_name = Path(file.filename or "input-file").name
    suffix = Path(original_name).suffix.casefold()
    allowed_suffixes = {".csv", ".xlsx", ".png", ".jpg", ".jpeg", ".webp", ".gif"}
    if suffix not in allowed_suffixes:
        raise HTTPException(status_code=400, detail="Upload a CSV, XLSX, PNG, JPG, WebP, or GIF file.")
    if suffix == ".xlsx" and not content.startswith(b"PK"):
        raise HTTPException(status_code=400, detail="The XLSX file is not valid.")
    image_signatures = {
        ".png": b"\x89PNG\r\n\x1a\n", ".jpg": b"\xff\xd8\xff", ".jpeg": b"\xff\xd8\xff",
        ".webp": b"RIFF", ".gif": b"GIF8",
    }
    if suffix in image_signatures and not content.startswith(image_signatures[suffix]):
        raise HTTPException(status_code=400, detail="The uploaded image is not valid.")
    if suffix == ".webp" and (len(content) < 12 or content[8:12] != b"WEBP"):
        raise HTTPException(status_code=400, detail="The uploaded WebP image is not valid.")

    upload_dir = Path(__file__).resolve().parents[2] / "uploads" / "viktor-workflow-inputs" / str(sheet_row)
    upload_dir.mkdir(parents=True, exist_ok=True)
    safe_stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(original_name).stem).strip("-")[:60] or "input"
    stored_name = f"{safe_stem}-{uuid.uuid4().hex[:10]}{suffix}"
    (upload_dir / stored_name).write_bytes(content)
    return {
        "ok": True,
        "file": {
            "filename": original_name,
            "url": f"/uploads/viktor-workflow-inputs/{sheet_row}/{stored_name}",
            "mime_type": str(file.content_type or "application/octet-stream"),
            "byte_size": len(content),
        },
    }


@router.post("/viktor_logs/new-task-request")
def create_viktor_new_task_request(
    data: NewTaskRequestCreate,
    user: dict = Depends(get_current_user),
):
    task_goal = data.task_goal.strip()
    detailed_prompt = data.detailed_prompt.strip()
    if not task_goal:
        raise HTTPException(status_code=400, detail="Task / Goal is required")
    if not detailed_prompt:
        raise HTTPException(status_code=400, detail="Detailed prompt / instructions are required")

    config, spreadsheet_id, _, sheet_name = _resolve_named_sheet("viktor_logs", "New Task Requests")
    _check_named_access(config, user, need_edit=True)
    from services.dashboard_features import enforce_dashboard_feature
    enforce_dashboard_feature(user, "viktor_logs", "can_feature_viktor_new_task")

    try:
        # Viktor reuses a Process Logs row but assigns a fresh Run ID for each
        # execution. Capture matching IDs before checking Run request so the
        # UI can ignore a completed execution left in that row.
        from services.viktor_process_log import find_process_log_run_ids
        previous_process_run_ids = find_process_log_run_ids(detailed_prompt)

        request_id = f"NTR-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:8].upper()}"
        requested_by = str(user.get("name") or user.get("email") or "User").strip()
        values = [[
            request_id,
            task_goal,
            detailed_prompt,
            data.links_files.strip(),
            requested_by,
            True,
            "Ready",
        ]]
        # Let Sheets allocate the row atomically. Limit table detection to A:E
        # so prefilled FALSE checkboxes do not push new requests past empty rows.
        appended = append_sheet_rows(
            spreadsheet_id,
            f"'{sheet_name}'!A:E",
            values,
            value_input_option="RAW",
            retry_on_error=False,
        )
        updated_range = appended.get("updates", {}).get("updatedRange", "")
        row_match = re.search(r"!\$?A\$?(\d+):", updated_range)
        target_row = int(row_match.group(1)) if row_match else None
        _invalidate_named_sheet_caches(config)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to create new task request: {e}")

    return {
        "ok": True,
        "request_id": request_id,
        "sheet_row": target_row,
        "status": "Ready",
        "previous_process_run_ids": previous_process_run_ids,
    }


def _invoice_tab_rows(spreadsheet_id: str, tab_name: str) -> list[dict[str, Any]]:
    raw = read_sheet(spreadsheet_id, f"'{tab_name}'!A1:ZZ")
    if not raw:
        return []
    return _sheet_rows(raw, _sheet_columns(raw))


def _invoice_active(value: Any) -> bool:
    return str(value or "").strip().upper() in {"TRUE", "1", "YES", "ACTIVE"}


_CUSTOM_INVOICE_TEMPLATE_DIR = Path(__file__).resolve().parents[2] / "viktor_templates"
_CUSTOM_INVOICE_TEMPLATE_REGISTRY = _CUSTOM_INVOICE_TEMPLATE_DIR / "custom_templates.json"
_VIKTOR_EXAMPLE_IMAGE_DIR = Path(__file__).resolve().parents[2] / "uploads" / "viktor-workflow-examples"
_VIKTOR_EXAMPLE_IMAGE_REGISTRY = _VIKTOR_EXAMPLE_IMAGE_DIR / "images.json"
_MAX_VIKTOR_EXAMPLE_IMAGE_BYTES = 8 * 1024 * 1024


def _viktor_example_images() -> dict[str, dict[str, Any]]:
    return read_registry(_VIKTOR_EXAMPLE_IMAGE_REGISTRY, dict)


def _save_viktor_example_images(records: dict[str, dict[str, Any]]) -> None:
    write_registry(_VIKTOR_EXAMPLE_IMAGE_REGISTRY, records)
_MAX_INVOICE_TEMPLATE_BYTES = 32 * 1024


def _custom_invoice_templates() -> list[dict[str, Any]]:
    return read_registry(_CUSTOM_INVOICE_TEMPLATE_REGISTRY, list)


def _invoice_template_kind(content: str) -> tuple[str, str]:
    lowered = content.casefold()
    if "<script" in lowered or "javascript:" in lowered:
        raise HTTPException(status_code=400, detail="Template scripts are not supported.")
    if "order.line_items" not in lowered or "{% for" not in lowered or "<table" not in lowered:
        raise HTTPException(status_code=400, detail="Unsupported template. A Liquid line-item invoice table is required.")
    if "matrix-table" in lowered or "size-cube" in lowered:
        return "matrix", "matrix"
    return "line_item", "custom" if _invoice_template_schema(content) else "line_item"


def _invoice_template_schema(content: str) -> dict[str, Any] | None:
    match = re.search(r"<!--\s*VIKTOR_TEMPLATE\s*([\s\S]*?)\s*VIKTOR_TEMPLATE\s*-->", content, re.IGNORECASE)
    if match:
        try:
            raw = json.loads(match.group(1))
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid VIKTOR_TEMPLATE JSON: {exc.msg}.")
        if not isinstance(raw, dict) or not isinstance(raw.get("fields"), list):
            raise HTTPException(status_code=400, detail="VIKTOR_TEMPLATE must contain a fields array.")
        allowed_types = {"text", "email", "date", "number", "textarea"}
        fields = []
        seen = set()
        for value in raw["fields"]:
            if not isinstance(value, dict):
                continue
            key = re.sub(r"[^a-zA-Z0-9_]", "", str(value.get("key", "")))
            if not key or key in seen:
                continue
            seen.add(key)
            field_type = str(value.get("type", "text")).lower()
            fields.append({
                "key": key,
                "label": str(value.get("label") or key.replace("_", " ").title())[:80],
                "type": field_type if field_type in allowed_types else "text",
                "placeholder": str(value.get("placeholder", ""))[:160],
                "required": bool(value.get("required", False)),
                "section": str(value.get("section", "Details"))[:80],
            })
        if not fields:
            raise HTTPException(status_code=400, detail="VIKTOR_TEMPLATE contains no valid fields.")
        theme = raw.get("theme") if isinstance(raw.get("theme"), dict) else {}
        allowed_item_keys = {"title", "sku", "style", "color", "size", "quantity", "price", "amount"}
        item_columns = []
        for value in raw.get("item_columns", []):
            if not isinstance(value, dict) or str(value.get("key", "")) not in allowed_item_keys:
                continue
            item_columns.append({"key": str(value["key"]), "label": str(value.get("label") or value["key"].title())[:50]})
        if not item_columns:
            item_columns = [{"key": key, "label": label} for key, label in (("sku", "SKU"), ("style", "Style"), ("color", "Color"), ("size", "Size"), ("quantity", "Quantity"), ("price", "Unit price"))]
        color = str(theme.get("color", "#334155"))
        accent = str(theme.get("accent", "#e2e8f0"))
        hex_color = re.compile(r"^#[0-9a-fA-F]{6}$")
        return {
            "title": str(raw.get("title", "Custom invoice"))[:100],
            "subtitle": str(raw.get("subtitle", ""))[:160],
            "fields": fields,
            "show_standard_fields": bool(raw.get("show_standard_fields", True)),
            "show_addresses": bool(raw.get("show_addresses", True)),
            "address_labels": raw.get("address_labels") if isinstance(raw.get("address_labels"), list) else ["Bill to", "Ship to"],
            "show_items": bool(raw.get("show_items", True)),
            "items_title": str(raw.get("items_title", "Invoice items"))[:80],
            "item_columns": item_columns,
            "allow_item_changes": bool(raw.get("allow_item_changes", True)),
            "show_charges": bool(raw.get("show_charges", True)),
            "show_notes": bool(raw.get("show_notes", True)),
            "show_totals": bool(raw.get("show_totals", True)),
            "total_label": str(raw.get("total_label", "Total due"))[:50],
            "theme": {"color": color if hex_color.match(color) else "#334155", "accent": accent if hex_color.match(accent) else "#e2e8f0"},
        }

    standard = {"order_name", "po_number", "created_at", "line_items", "billing_address", "shipping_address", "total_price", "tax_price", "note", "discounts", "shipping_methods", "line_items_subtotal_price"}
    inferred = []
    for key in dict.fromkeys(re.findall(r"\border\.([a-zA-Z_][a-zA-Z0-9_]*)\b", content)):
        if key not in standard:
            inferred.append({"key": key, "label": key.replace("_", " ").title(), "type": "text", "placeholder": "", "required": False, "section": "Template details"})
    return {"title": "Custom invoice", "subtitle": "", "fields": inferred, "show_standard_fields": True, "show_addresses": True, "address_labels": ["Bill to", "Ship to"], "theme": {"color": "#334155", "accent": "#e2e8f0"}} if inferred else None


def _invoice_template_record(row: dict[str, Any]) -> dict[str, Any]:
    editor_type = row.get("editor_type", "line_item")
    layout = row.get("layout", editor_type)
    schema = row.get("schema")
    file_name = Path(str(row.get("file_name", ""))).name
    if file_name:
        try:
            content = (_CUSTOM_INVOICE_TEMPLATE_DIR / file_name).read_text(encoding="utf-8")
            editor_type, layout = _invoice_template_kind(content)
            schema = _invoice_template_schema(content)
        except (OSError, HTTPException):
            pass
    return {
        "key": row.get("key", ""),
        "name": row.get("name", ""),
        "description": row.get("description", ""),
        "active": _invoice_active(row.get("active", True)),
        "editor_type": editor_type,
        "layout": layout,
        "schema": schema,
        "custom": True,
    }


def _resolve_invoice_dashboard_row(dashboard: list[dict[str, Any]]) -> dict[str, Any]:
    """Resolve the one live Dashboard row that owns the wholesale invoice trigger."""
    matches = [
        row for row in dashboard
        if str(row.get("Category") or row.get("__col_0") or "").strip().casefold() == "wholesale"
        and str(row.get("Task") or row.get("__col_1") or "").strip().casefold() == "create wholesale invoice"
    ]
    if not matches:
        raise HTTPException(
            status_code=400,
            detail="The live Dashboard is missing Wholesale → Create wholesale invoice.",
        )
    if len(matches) > 1:
        raise HTTPException(
            status_code=409,
            detail="The live Dashboard contains duplicate Wholesale → Create wholesale invoice rows.",
        )
    return matches[0]


def _invoice_public_order(order: dict[str, Any]) -> dict[str, Any]:
    def address(value: Any) -> dict[str, Any]:
        source = value if isinstance(value, dict) else {}
        return {
            key: source.get(key)
            for key in ("name", "company", "address1", "address2", "city", "province", "province_code", "zip", "country", "country_code", "phone")
        }

    items = []
    for item in order.get("line_items") or []:
        items.append({
            "id": item.get("id"),
            "title": item.get("title") or item.get("name") or "",
            "sku": item.get("sku") or "",
            "variant_title": item.get("variant_title") or "",
            "quantity": item.get("quantity") or 0,
            "price": item.get("price") or "0",
            "total_discount": item.get("total_discount") or "0",
        })
    return {
        "id": order.get("id"),
        "name": order.get("name") or f"#{order.get('order_number', '')}",
        "order_number": order.get("order_number"),
        "created_at": order.get("created_at"),
        "currency": order.get("currency"),
        "email": order.get("email") or "",
        "phone": order.get("phone") or "",
        "note": order.get("note") or "",
        "subtotal_price": order.get("subtotal_price") or "0",
        "total_discounts": order.get("total_discounts") or "0",
        "total_tax": order.get("total_tax") or "0",
        "total_price": order.get("total_price") or "0",
        "financial_status": order.get("financial_status") or "",
        "fulfillment_status": order.get("fulfillment_status") or "",
        "billing_address": address(order.get("billing_address")),
        "shipping_address": address(order.get("shipping_address")),
        "line_items": items,
        "shipping_lines": [
            {"title": line.get("title") or "", "price": line.get("price") or "0"}
            for line in (order.get("shipping_lines") or [])
        ],
    }


@router.get("/viktor_logs/invoice-config")
def get_viktor_invoice_config(user: dict = Depends(get_current_user)):
    config, spreadsheet_id, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user)
    stores = _invoice_tab_rows(spreadsheet_id, "Invoice Stores")
    templates = _invoice_tab_rows(spreadsheet_id, "Invoice Templates")
    return {
        "stores": [
            {
                "key": row.get("Store Key", ""),
                "name": row.get("Store Name", ""),
                "logo_title": row.get("Logo Title", ""),
                "address": row.get("Address", ""),
                "contact": row.get("Contact", ""),
                "terms": row.get("Terms", ""),
                "active": _invoice_active(row.get("Active")),
            }
            for row in stores if row.get("Store Key")
        ],
        "templates": [
            {
                "key": row.get("Template Key", ""),
                "name": row.get("Template Name", ""),
                "description": row.get("Description", ""),
                "active": _invoice_active(row.get("Active")),
                "editor_type": "matrix" if str(row.get("Template Key", "")).casefold() == "matrix" else "line_item",
                "layout": "matrix" if str(row.get("Template Key", "")).casefold() == "matrix" else "line_item",
                "custom": False,
            }
            for row in templates if row.get("Template Key")
        ] + [_invoice_template_record(row) for row in _custom_invoice_templates() if row.get("key")],
    }


@router.post("/viktor_logs/invoice-template")
def upload_viktor_invoice_template(
    data: InvoiceTemplateUpload,
    user: dict = Depends(get_current_user),
):
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user, need_edit=True)
    file_name = Path(data.file_name).name.strip()
    if not file_name.casefold().endswith(".txt"):
        raise HTTPException(status_code=400, detail="Only .txt invoice templates can be uploaded.")
    content_bytes = data.content.encode("utf-8")
    if not content_bytes or len(content_bytes) > _MAX_INVOICE_TEMPLATE_BYTES:
        raise HTTPException(status_code=400, detail="Template must be between 1 byte and 32 KB.")
    editor_type, layout = _invoice_template_kind(data.content)
    name = Path(file_name).stem.strip() or "Custom invoice template"
    base_key = re.sub(r"[^a-z0-9]+", "_", name.casefold()).strip("_") or "custom_template"
    key = f"custom_{base_key}"
    content_hash = hashlib.sha256(content_bytes).hexdigest()
    with registry_lock(_CUSTOM_INVOICE_TEMPLATE_REGISTRY):
        records = _custom_invoice_templates()
        for existing in records:
            existing_name = str(existing.get("name", "")).strip().casefold()
            if existing_name == name.casefold():
                raise HTTPException(status_code=409, detail=f'An uploaded template named "{name}" already exists.')
            existing_hash = str(existing.get("content_hash", ""))
            if not existing_hash:
                existing_file = _CUSTOM_INVOICE_TEMPLATE_DIR / Path(str(existing.get("file_name", ""))).name
                try:
                    existing_hash = hashlib.sha256(existing_file.read_bytes()).hexdigest()
                except OSError:
                    existing_hash = ""
            if existing_hash == content_hash:
                raise HTTPException(status_code=409, detail=f'This template is already uploaded as "{existing.get("name", "Custom template")}".')
        existing_keys = {str(row.get("key", "")) for row in records}
        if key in existing_keys:
            suffix = 2
            while f"{key}_{suffix}" in existing_keys:
                suffix += 1
            key = f"{key}_{suffix}"
        stored_name = f"{key}.txt"
        record = {
            "key": key,
            "name": name,
            "description": f"Custom uploaded template: {name}",
            "active": True,
            "file_name": stored_name,
            "editor_type": editor_type,
            "layout": layout,
            "schema": _invoice_template_schema(data.content),
            "content_hash": content_hash,
        }
        _CUSTOM_INVOICE_TEMPLATE_DIR.mkdir(parents=True, exist_ok=True)
        template_path = _CUSTOM_INVOICE_TEMPLATE_DIR / stored_name
        template_path.write_text(data.content, encoding="utf-8")
        records.append(record)
        try:
            write_registry(_CUSTOM_INVOICE_TEMPLATE_REGISTRY, records)
        except Exception:
            discard_unreferenced_asset(template_path)
            raise
        return {"ok": True, "template": _invoice_template_record(record)}


@router.delete("/viktor_logs/invoice-template/{template_key}")
def delete_viktor_invoice_template(
    template_key: str,
    user: dict = Depends(get_current_user),
):
    config, _, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user, need_edit=True)
    clean_key = template_key.strip()
    with registry_lock(_CUSTOM_INVOICE_TEMPLATE_REGISTRY):
        records = _custom_invoice_templates()
        record = next((row for row in records if str(row.get("key", "")) == clean_key), None)
        if not record:
            raise HTTPException(status_code=404, detail="Uploaded invoice template was not found.")
        file_name = Path(str(record.get("file_name", ""))).name
        template_path = (_CUSTOM_INVOICE_TEMPLATE_DIR / file_name).resolve() if file_name else None
        if template_path and template_path.parent != _CUSTOM_INVOICE_TEMPLATE_DIR.resolve():
            raise HTTPException(status_code=400, detail="Invalid uploaded template path.")
        remaining = [row for row in records if str(row.get("key", "")) != clean_key]
        write_registry(_CUSTOM_INVOICE_TEMPLATE_REGISTRY, remaining)
        if template_path:
            discard_unreferenced_asset(template_path)
    return {"ok": True, "template_key": clean_key}


@router.get("/viktor_logs/invoice-orders")
def search_viktor_invoice_orders(
    store_key: str,
    query: str = "",
    user: dict = Depends(get_current_user),
):
    config, spreadsheet_id, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user)
    stores = _invoice_tab_rows(spreadsheet_id, "Invoice Stores")
    store = next((row for row in stores if str(row.get("Store Key", "")).lower() == store_key.strip().lower() and _invoice_active(row.get("Active"))), None)
    if not store:
        raise HTTPException(status_code=400, detail="Selected invoice store is inactive or unavailable.")
    clean_query = query.strip()
    if clean_query.isdigit():
        clean_query = f"#{clean_query}"
    params = {"status": "any", "limit": "20"}
    if clean_query:
        params["name"] = clean_query
    try:
        from services.shopify_service import _shopify_get
        response = _shopify_get(store_key.strip().lower(), f"orders.json?{urlparse.urlencode(params)}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Unable to load Shopify orders for {store.get('Store Name')}: {exc}")
    return {"orders": [_invoice_public_order(order) for order in (response.get("orders") or [])]}


@router.post("/viktor_logs/invoice-request")
def create_viktor_invoice_request(
    data: InvoiceRequestCreate,
    user: dict = Depends(get_current_user),
):
    config, spreadsheet_id, _, _ = _resolve_named_sheet("viktor_logs")
    _check_named_access(config, user, need_edit=True)
    action = data.action.strip().lower()
    if action not in {"preview", "finalize"}:
        raise HTTPException(status_code=400, detail="Invoice action must be preview or finalize.")
    stores = _invoice_tab_rows(spreadsheet_id, "Invoice Stores")
    templates = _invoice_tab_rows(spreadsheet_id, "Invoice Templates")
    store = next((row for row in stores if str(row.get("Store Key", "")).lower() == data.store_key.strip().lower()), None)
    template = next((row for row in templates if str(row.get("Template Key", "")).lower() == data.template_key.strip().lower()), None)
    custom_template = next((row for row in _custom_invoice_templates() if str(row.get("key", "")).lower() == data.template_key.strip().lower()), None)
    if not store or not _invoice_active(store.get("Active")):
        raise HTTPException(status_code=400, detail="Selected invoice store is inactive or unavailable.")
    if (not template or not _invoice_active(template.get("Active"))) and (not custom_template or not _invoice_active(custom_template.get("active", True))):
        raise HTTPException(status_code=400, detail="Selected invoice template is inactive or unavailable.")
    if not data.order_name.strip():
        raise HTTPException(status_code=400, detail="A Shopify order is required.")

    invoice = data.invoice_data if isinstance(data.invoice_data, dict) else {}
    billing = invoice.get("billing_address") if isinstance(invoice.get("billing_address"), dict) else {}
    items = invoice.get("items") if isinstance(invoice.get("items"), list) else []
    custom_schema = _invoice_template_record(custom_template).get("schema") if custom_template else None
    requires_addresses = not isinstance(custom_schema, dict) or custom_schema.get("show_addresses", True)
    requires_standard_fields = not isinstance(custom_schema, dict) or custom_schema.get("show_standard_fields", True)
    validation_errors: list[str] = []
    if requires_addresses and not str(billing.get("name") or billing.get("company") or "").strip():
        validation_errors.append("Customer or business name is required.")
    if requires_addresses and not str(invoice.get("customer_email") or invoice.get("customer_phone") or billing.get("phone") or "").strip():
        validation_errors.append("Customer contact is required.")
    if requires_addresses and not str(billing.get("address1") or "").strip():
        validation_errors.append("Billing address is required.")
    if requires_addresses and not str(billing.get("city") or "").strip():
        validation_errors.append("Billing city is required.")
    if requires_addresses and not str(billing.get("zip") or "").strip():
        validation_errors.append("Billing postal or ZIP code is required.")
    if not str(invoice.get("invoice_number") or "").strip():
        validation_errors.append("Invoice number is required.")
    if not str(invoice.get("invoice_date") or "").strip():
        validation_errors.append("Invoice date is required.")
    if requires_standard_fields and not str(invoice.get("payment_terms") or "").strip():
        validation_errors.append("Payment terms are required.")
    if isinstance(custom_schema, dict):
        for field in custom_schema.get("fields", []):
            if field.get("required") and not str(invoice.get(field.get("key"), "")).strip():
                validation_errors.append(f"{field.get('label') or field.get('key')} is required.")
    if not items:
        validation_errors.append("At least one item is required.")
    for index, item in enumerate(items):
        item = item if isinstance(item, dict) else {}
        if not str(item.get("style") or "").strip():
            validation_errors.append(f"Style is required for item {index + 1}.")
        if not str(item.get("color") or "").strip():
            validation_errors.append(f"Color is required for item {index + 1}.")
        if not str(item.get("size") or "").strip():
            validation_errors.append(f"Size is required for item {index + 1}.")
        try:
            quantity = float(item.get("quantity") or 0)
            if isinstance(item.get("quantity"), bool) or not math.isfinite(quantity) or not quantity.is_integer() or not 0 < quantity <= 9007199254740991:
                validation_errors.append(f"Quantity must be a positive whole number for item {index + 1}.")
        except (TypeError, ValueError, OverflowError):
            validation_errors.append(f"Quantity is invalid for item {index + 1}.")
        try:
            price = float(item.get("price"))
            if isinstance(item.get("price"), bool) or not math.isfinite(price) or price < 0:
                validation_errors.append(f"Unit price must be a valid non-negative amount for item {index + 1}.")
        except (TypeError, ValueError, OverflowError):
            validation_errors.append(f"Unit price is invalid for item {index + 1}.")
    for field, label in (("shipping", "Shipping"), ("tax", "Tax"), ("discount", "Discount")):
        try:
            amount = float(invoice.get(field))
            if isinstance(invoice.get(field), bool) or not math.isfinite(amount) or amount < 0:
                validation_errors.append(f"{label} must be a valid non-negative amount.")
        except (TypeError, ValueError, OverflowError):
            validation_errors.append(f"{label} must be a valid non-negative amount.")
    for field in ("subtotal", "total"):
        if field not in invoice:
            continue
        try:
            if isinstance(invoice[field], bool) or not math.isfinite(float(invoice[field])):
                validation_errors.append(f"Invoice {field} must be a finite amount.")
        except (TypeError, ValueError, OverflowError):
            validation_errors.append(f"Invoice {field} must be a finite amount.")
    try:
        if float(invoice.get("discount") or 0) > 0 and not str(invoice.get("discount_type") or data.discount_type or "").strip():
            validation_errors.append("Discount type is required when a discount value is provided.")
    except (TypeError, ValueError, OverflowError):
        pass
    if validation_errors:
        raise HTTPException(status_code=400, detail=" ".join(validation_errors))

    preview = None
    if action == "finalize":
        if not data.revision_of.strip():
            raise HTTPException(status_code=400, detail="Finalize requires a reviewed preview request.")
        request_rows = _invoice_tab_rows(spreadsheet_id, "Invoice Requests")
        preview = next((row for row in request_rows if str(row.get("Request ID") or "").strip() == data.revision_of.strip()), None)
        if not preview:
            raise HTTPException(status_code=400, detail="The preview request could not be found.")
        if str(preview.get("Status") or "").strip().lower() != "needs review":
            raise HTTPException(status_code=400, detail="Finalize is available only when the preview status is Needs review.")
        if not any(str(preview.get(field) or "").strip() for field in ("Output HTML", "Output PDF", "Direct Link")):
            raise HTTPException(status_code=400, detail="Finalize requires a completed preview output.")

    dashboard = _invoice_tab_rows(spreadsheet_id, "Dashboard")
    dashboard_item = _resolve_invoice_dashboard_row(dashboard)
    dashboard_row = int(dashboard_item.get("sheet_row") or 0)
    if dashboard_row < 2:
        raise HTTPException(status_code=400, detail="The live wholesale invoice Dashboard row is invalid.")

    structured = {
        "schema": "wholesale_invoice_request_v1",
        "action": action,
        "store_key": str(store.get("Store Key")),
        "template_key": str(template.get("Template Key") if template else custom_template.get("key")),
        "order_name": data.order_name.strip(),
        "invoice": data.invoice_data,
    }
    if custom_template:
        template_path = _CUSTOM_INVOICE_TEMPLATE_DIR / Path(str(custom_template.get("file_name", ""))).name
        try:
            structured["custom_template"] = {
                "name": custom_template.get("name"),
                "editor_type": custom_template.get("editor_type"),
                "layout": custom_template.get("layout"),
                "content": template_path.read_text(encoding="utf-8"),
            }
        except OSError:
            raise HTTPException(status_code=400, detail="The uploaded template file is unavailable.")
    try:
        structured_json = json.dumps(structured, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invoice data must contain valid JSON values and finite numbers.")
    if len(structured_json) > 45000:
        raise HTTPException(status_code=400, detail="Invoice request is too large for a Google Sheet cell.")
    if preview is not None:
        try:
            # Column K is stable even when a sheet administrator renames its header.
            reviewed_request = json.loads(str(preview.get("__col_10") or ""))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="The reviewed preview data is unavailable. Generate a new preview before finalizing.")
        if reviewed_request != {**structured, "action": "preview"}:
            raise HTTPException(status_code=400, detail="The invoice differs from the reviewed preview. Preview the current invoice before finalizing.")

    request_id = f"INV-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:6].upper()}"
    requested_by = user.get("name") or user.get("email") or "Dashboard user"
    status = "Ready"
    request_row = [
        request_id,
        datetime.now(timezone.utc).isoformat(),
        str(requested_by),
        str(dashboard_row),
        str(store.get("Store Key")),
        str(store.get("Store Name")),
        str(template.get("Template Key") if template else custom_template.get("key")),
        str(template.get("Template Name") if template else custom_template.get("name")),
        "Shopify Order",
        data.order_name.strip(),
        structured_json,
        data.discount_type,
        data.discount_value,
        "TRUE" if data.refresh_data else "FALSE",
        data.revision_of,
        status,
        "",
        "",
        "",
        "",
    ]
    dashboard_payload = json.dumps({"request_id": request_id, "action": action}, separators=(",", ":"))
    try:
        from services.viktor_workflow import queue_invoice
        queue_invoice(spreadsheet_id, dashboard_row, request_row, dashboard_payload)
        _invalidate_named_sheet_caches(config)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to queue invoice request: {exc}")
    return {"ok": True, "request_id": request_id, "status": status, "action": action}
