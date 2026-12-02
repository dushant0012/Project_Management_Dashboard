# Part of routes.products. Loaded in order by routes/products/__init__.py.
# Earlier feature files already defined the names this file uses.
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

def _sheet_note_tab_name() -> str:
    return get_sheet_title_by_gid(SHEET_NOTE_SPREADSHEET_ID, SHEET_NOTE_GID) or "Sheet1"


def _col_letter(index: int) -> str:
    if index < 0:
        raise HTTPException(status_code=400, detail="Invalid column index")
    letters = ""
    n = index + 1
    while n:
        n, rem = divmod(n - 1, 26)
        letters = chr(65 + rem) + letters
    return letters




def _sheet_note_error_message(action: str, exc: Exception) -> str:
    text = str(exc)
    if "does not have permission" in text or "returned \"The caller does not have permission" in text:
        return (
            f"Sheet Note {action} failed: Google Sheet editor permission missing. "
            "Share the sheet with tdo-ops@email-agent-491107.iam.gserviceaccount.com as Editor."
        )
    return f"Sheet Note {action} failed: {exc}"


def _sheet_note_payload() -> dict:
    sheet_name = _sheet_note_tab_name()
    raw = read_sheet(SHEET_NOTE_SPREADSHEET_ID, f"'{sheet_name}'!A1:ZZ")
    max_cols = max(3, max((len(row) for row in raw), default=0))
    headers = []
    if raw:
        headers = [str(raw[0][i]) if i < len(raw[0]) else "" for i in range(max_cols)]
    headers = [h if h.strip() else f"Column {i + 1}" for i, h in enumerate(headers or ["", "", ""])]
    rows = []
    for sheet_row, row in enumerate(raw[1:], start=2):
        values = [str(row[i]) if i < len(row) else "" for i in range(len(headers))]
        rows.append({"sheet_row": sheet_row, "values": values})
    min_visible_rows = 15
    next_sheet_row = len(rows) + 2
    while len(rows) < min_visible_rows:
        rows.append({"sheet_row": next_sheet_row, "values": ["" for _ in headers]})
        next_sheet_row += 1
    return {
        "spreadsheet_id": SHEET_NOTE_SPREADSHEET_ID,
        "sheet_gid": SHEET_NOTE_GID,
        "sheet_name": sheet_name,
        "headers": headers,
        "rows": rows,
        "google_sheet_url": f"https://docs.google.com/spreadsheets/d/{SHEET_NOTE_SPREADSHEET_ID}/edit?gid={SHEET_NOTE_GID}#gid={SHEET_NOTE_GID}",
    }


@router.get("/sheet-note")
async def get_sheet_note(user: dict = Depends(require_dashboard_feature("products", "can_feature_products_sheet_note"))):
    try:
        return _sheet_note_payload()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to load Sheet Note: {e}")


@router.patch("/sheet-note/cell")
async def update_sheet_note_cell(data: dict = Body(...), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_sheet_note"))):
    try:
        sheet_row = int(data.get("sheet_row"))
        col_index = int(data.get("col_index"))
    except Exception:
        raise HTTPException(status_code=400, detail="sheet_row and col_index are required")
    if sheet_row < 1:
        raise HTTPException(status_code=400, detail="Invalid row")
    value = "" if data.get("value") is None else str(data.get("value"))
    sheet_name = _sheet_note_tab_name()
    cell = f"'{sheet_name}'!{_col_letter(col_index)}{sheet_row}"
    try:
        write_sheet(SHEET_NOTE_SPREADSHEET_ID, cell, [[value]], value_input_option="RAW")
        return {"ok": True, "cell": cell, "value": value}
    except Exception as e:
        raise HTTPException(status_code=500, detail=_sheet_note_error_message("cell update", e))


@router.post("/sheet-note/row")
async def add_sheet_note_row(data: dict = Body(default={}), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_sheet_note"))):
    payload = _sheet_note_payload()
    headers = payload.get("headers") or ["Column 1", "Column 2", "Column 3"]
    values = data.get("values") or []
    row = [("" if i >= len(values) or values[i] is None else str(values[i])) for i in range(len(headers))]
    sheet_name = payload["sheet_name"]
    try:
        append_sheet_rows(SHEET_NOTE_SPREADSHEET_ID, f"'{sheet_name}'!A:{_col_letter(len(headers) - 1)}", [row], value_input_option="RAW")
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=_sheet_note_error_message("row add", e))


@router.delete("/sheet-note/row/{sheet_row}")
async def delete_sheet_note_row(sheet_row: int, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_sheet_note"))):
    if sheet_row <= 1:
        raise HTTPException(status_code=400, detail="Header row cannot be deleted")
    try:
        batch_update(SHEET_NOTE_SPREADSHEET_ID, [{
            "deleteDimension": {
                "range": {"sheetId": SHEET_NOTE_GID, "dimension": "ROWS", "startIndex": sheet_row - 1, "endIndex": sheet_row}
            }
        }])
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=_sheet_note_error_message("row delete", e))


@router.post("/sheet-note/column")
async def add_sheet_note_column(data: dict = Body(default={}), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_sheet_note"))):
    payload = _sheet_note_payload()
    col_index = len(payload.get("headers") or [])
    name = str(data.get("name") or f"Column {col_index + 1}")
    sheet_name = payload["sheet_name"]
    cell = f"'{sheet_name}'!{_col_letter(col_index)}1"
    try:
        write_sheet(SHEET_NOTE_SPREADSHEET_ID, cell, [[name]], value_input_option="RAW")
        return {"ok": True, "col_index": col_index, "name": name}
    except Exception as e:
        raise HTTPException(status_code=500, detail=_sheet_note_error_message("column add", e))


@router.put("/sheet-note/column/{col_index}")
async def rename_sheet_note_column(col_index: int, data: dict = Body(...), user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_sheet_note"))):
    name = str(data.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Column name is required")
    sheet_name = _sheet_note_tab_name()
    cell = f"'{sheet_name}'!{_col_letter(col_index)}1"
    try:
        write_sheet(SHEET_NOTE_SPREADSHEET_ID, cell, [[name]], value_input_option="RAW")
        return {"ok": True, "col_index": col_index, "name": name}
    except Exception as e:
        raise HTTPException(status_code=500, detail=_sheet_note_error_message("column rename", e))


@router.delete("/sheet-note/column/{col_index}")
async def delete_sheet_note_column(col_index: int, user: dict = Depends(require_dashboard_feature("products", "can_feature_products_edit_sheet_note"))):
    if col_index < 0:
        raise HTTPException(status_code=400, detail="Invalid column")
    try:
        batch_update(SHEET_NOTE_SPREADSHEET_ID, [{
            "deleteDimension": {
                "range": {"sheetId": SHEET_NOTE_GID, "dimension": "COLUMNS", "startIndex": col_index, "endIndex": col_index + 1}
            }
        }])
        return {"ok": True}
    except Exception as e:
        raise HTTPException(status_code=500, detail=_sheet_note_error_message("column delete", e))


@router.put("/notes")
def upsert_note(data: NoteUpsert, user: dict = Depends(require_section("products", need_edit=True))):
    _require_product_notes_edit(user)
    user_id = int(user["id"])
    updated_by = data.updated_by or user.get("email") or user.get("username") or user.get("name") or str(user_id)
    with get_db(write=True) as conn:
        conn.execute("""
            INSERT INTO product_notes (style_number, user_id, note, updated_at, updated_by)
            VALUES (?, ?, ?, datetime('now'), ?)
            ON CONFLICT(style_number, user_id) DO UPDATE SET
                note=excluded.note, updated_at=datetime('now'), updated_by=excluded.updated_by
        """, (data.style_number, user_id, data.note, updated_by))
    return {"success": True}



@router.put("/notes/bulk")
def upsert_notes_bulk(items: list[NoteUpsert] = Body(...), user: dict = Depends(require_section("products", need_edit=True))):
    _require_product_notes_edit(user)
    user_id = int(user["id"])
    if not items:
        return {"success": True, "updated": 0}
    with get_db(write=True) as conn:
        for data in items:
            updated_by = data.updated_by or user.get("email") or user.get("username") or user.get("name") or str(user_id)
            conn.execute("""
                INSERT INTO product_notes (style_number, user_id, note, updated_at, updated_by)
                VALUES (?, ?, ?, datetime('now'), ?)
                ON CONFLICT(style_number, user_id) DO UPDATE SET
                    note=excluded.note, updated_at=datetime('now'), updated_by=excluded.updated_by
            """, (data.style_number, user_id, data.note, updated_by))
    return {"success": True, "updated": len(items)}
def _require_product_notes_edit(user: dict) -> None:
    from services.dashboard_features import enforce_dashboard_feature
    enforce_dashboard_feature(user, "products", "can_feature_products_all")
    if not (check_section_access(user, "products", need_edit=True, need_sub_edit_notes=True)
            or check_section_access(user, "products", need_edit=True, need_sub_edit_push_edit_notes=True)):
        raise HTTPException(status_code=403, detail="Products Notes edit access required")


@router.get("/notes")
def get_all_notes(user: dict = Depends(_require_product_metadata())):
    user_id = int(user["id"])
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM product_notes WHERE user_id = ?", (user_id,)).fetchall()
    return {r["style_number"]: dict(r) for r in rows}


FERZAN_ADMIN_EMAIL = "felyasof@thedressoutlet.com"

def _is_ferzan_admin(user: dict) -> bool:
    return (
        user.get("role") == "admin"
        and str(user.get("email") or "").strip().lower() == FERZAN_ADMIN_EMAIL
    )

def _require_ferzan_admin(user: dict = Depends(get_current_user)) -> dict:
    if not _is_ferzan_admin(user):
        raise HTTPException(status_code=403, detail="Forbidden: Ferzan admin account only")
    return user


@router.get("/costs")
def get_product_costs(user: dict = Depends(_require_ferzan_admin)):
    """Fetch stored product costs. Strictly restricted to Ferzan admin account."""
    with get_db() as conn:
        rows = conn.execute("SELECT style_number, cost FROM product_costs").fetchall()
    return {r["style_number"]: r["cost"] for r in rows if r["cost"] is not None}


@router.put("/cost")
def update_product_cost(data: CostUpdate, user: dict = Depends(_require_ferzan_admin)):
    """Update or insert product cost for a style. Strictly restricted to Ferzan admin account."""
    updated_by = data.updated_by or user.get("email") or "ferzan"
    with get_db(write=True) as conn:
        conn.execute("""
            INSERT INTO product_costs (style_number, cost, updated_at, updated_by)
            VALUES (?, ?, datetime('now'), ?)
            ON CONFLICT(style_number) DO UPDATE SET
                cost=excluded.cost, updated_at=datetime('now'), updated_by=excluded.updated_by
        """, (data.style_number, data.cost, updated_by))
    cache_delete_pattern("products:*")
    return {"success": True}


@router.put("/cost/bulk")
def update_product_costs_bulk(items: list[CostUpdate] = Body(...), user: dict = Depends(_require_ferzan_admin)):
    """Update or insert product costs in bulk. Strictly restricted to Ferzan admin account."""
    if not items:
        return {"success": True, "updated": 0}
    with get_db(write=True) as conn:
        for item in items:
            updated_by = item.updated_by or user.get("email") or "ferzan"
            conn.execute("""
                INSERT INTO product_costs (style_number, cost, updated_at, updated_by)
                VALUES (?, ?, datetime('now'), ?)
                ON CONFLICT(style_number) DO UPDATE SET
                    cost=excluded.cost, updated_at=datetime('now'), updated_by=excluded.updated_by
            """, (item.style_number, item.cost, updated_by))
    cache_delete_pattern("products:*")
    return {"success": True, "updated": len(items)}


@router.put("/tags")
def update_local_tags(data: LocalTagsUpdate, user: dict = Depends(_require_product_read("need_sub_edit_push_edit_tags"))):
    try:
        db_path = settings.DATA_DB_PATH
        conn = sqlite3.connect(db_path)
        conn.execute("UPDATE dashboard SET tags = ? WHERE style = ?", (data.tags, data.style_number))
        conn.commit()
        conn.close()

        # Update app.db product_cache table
        with get_db(write=True) as app_conn:
            app_conn.execute(
                "UPDATE product_cache SET current_target_tags = ? WHERE style_number = ?",
                (data.tags, data.style_number)
            )

        # Invalidate cache for products
        cache_delete_pattern("products:*")
        cache_delete("product_tags")
        return {"success": True, "message": "Tags updated successfully"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
