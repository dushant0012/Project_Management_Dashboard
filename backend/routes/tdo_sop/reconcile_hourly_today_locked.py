# Loaded with the other parts of this package. Names defined above are shared.


def _reconcile_hourly_today_locked(
    work_date: str,
    raw: list[list[str]],
) -> list[list[str]]:
    """Keep TODAY's roster rows canonical, never touching other dates.

    1. Physically deletes duplicate roster rows for today (same first name
       twice, e.g. "Keshav" + "keshav") from the shared sheet, so every
       environment (local AND live) stops showing duplicates. A duplicate is
       only removed when it has NO task content; the row with content is kept.
    2. Backfills the account id onto an id-less roster row (e.g. a row created
       before that member's account existed) so it becomes editable.
    3. Appends any roster name still missing for today.
    """
    from services.sheets import (
        append_sheet_rows,
        batch_update,
        get_sheet_id_by_title,
        read_sheet,
        write_sheet,
    )

    # Reconciliation must use a live snapshot; a stale cached roster could
    # otherwise create duplicate employee/date rows.
    _validate_hourly_headers(raw)
    if not raw:
        raise RuntimeError("Hourly sheet header disappeared during reconciliation")

    def _todays_rows(snapshot: list[list[str]]) -> list[tuple[int, list[str]]]:
        out: list[tuple[int, list[str]]] = []
        for row_num, values in enumerate(snapshot[1:], start=2):
            padded = (list(values) + [""] * len(HOURLY_HEADERS))[:len(HOURLY_HEADERS)]
            if str(padded[HOURLY_COL_WORK_DATE]).strip() == work_date:
                out.append((row_num, padded))
        return out

    def _content_count(padded: list[str]) -> int:
        return sum(1 for cell in padded[1:HOURLY_PUBLIC_COLUMN_COUNT] if str(cell).strip())

    # â”€â”€ 1) delete empty duplicate roster rows for today â”€â”€
    todays = _todays_rows(raw)
    groups: dict[str, list[tuple[int, list[str]]]] = {}
    for row_num, padded in todays:
        first = str(padded[0]).strip().split(" ")[0].lower()
        if first in HOURLY_ALLOWED_EMPLOYEES:
            groups.setdefault(first, []).append((row_num, padded))

    rows_to_delete: list[int] = []
    for entries in groups.values():
        if len(entries) <= 1:
            continue
        # keep the row with the most filled task cells; tie -> earliest row
        keep_row = sorted(entries, key=lambda e: (-_content_count(e[1]), e[0]))[0][0]
        rows_to_delete.extend(
            row_num
            for row_num, padded in entries
            if row_num != keep_row and _content_count(padded) == 0
        )

    if rows_to_delete:
        sheet_id = get_sheet_id_by_title(SPREADSHEET_ID, HOURLY_SHEET_TAB)
        if sheet_id is not None:
            # bottom-up so earlier deletions never shift later targets
            batch_update(SPREADSHEET_ID, [
                {
                    "deleteDimension": {
                        "range": {
                            "sheetId": sheet_id,
                            "dimension": "ROWS",
                            "startIndex": row_num - 1,  # 0-based, inclusive
                            "endIndex": row_num,        # exclusive
                        }
                    }
                }
                for row_num in sorted(rows_to_delete, reverse=True)
            ])
            raw = read_sheet(SPREADSHEET_ID, HOURLY_RANGE)
            _validate_hourly_headers(raw)
            todays = _todays_rows(raw)

    staff = _get_active_hourly_staff()
    account_by_first: dict[str, int] = {
        str(name).strip().split(" ")[0].lower(): employee_id
        for employee_id, name in staff
        if employee_id is not None
    }

    # â”€â”€ 2) backfill account ids onto id-less roster rows for today â”€â”€
    backfilled = False
    existing_employee_ids: set[str] = set()
    existing_first_names: set[str] = set()
    for row_num, padded in todays:
        employee_id = str(padded[HOURLY_COL_EMPLOYEE_ID]).strip()
        employee_name = str(padded[0]).strip()
        first_name = employee_name.split(" ")[0].lower() if employee_name else ""
        if not employee_id and first_name in account_by_first:
            employee_id = str(account_by_first[first_name])
            try:
                write_sheet(
                    SPREADSHEET_ID,
                    f"'{HOURLY_SHEET_TAB}'!N{row_num}",
                    [[employee_id]],
                    value_input_option="RAW",
                )
                backfilled = True
            except Exception as e:  # row stays visible (read-only) on failure
                print(f"[hourly] employee id backfill failed for row {row_num}: {e}")
        if employee_id:
            existing_employee_ids.add(employee_id)
        if first_name:
            existing_first_names.add(first_name)

    # â”€â”€ 3) append roster names still missing for today â”€â”€
    # A roster name already present for today (by first name, or by its linked
    # account id) is never appended again â€” duplicates can never be created.
    missing_staff = [
        (employee_id, name)
        for employee_id, name in staff
        if (employee_id is None or str(employee_id) not in existing_employee_ids)
        and str(name).strip().split(" ")[0].lower() not in existing_first_names
    ]
    if not missing_staff:
        if backfilled:
            raw = read_sheet(SPREADSHEET_ID, HOURLY_RANGE)
            _validate_hourly_headers(raw)
        return raw

    new_rows = [
        [name] + [""] * 11 + [work_date, str(employee_id) if employee_id is not None else ""]
        for employee_id, name in missing_staff
    ]
    append_sheet_rows(
        SPREADSHEET_ID,
        HOURLY_RANGE,
        new_rows,
        value_input_option="RAW",
    )

    # Sheets chooses the physical row positions for append operations. Re-read
    # so every returned sheet_row is the actual authoritative position.
    refreshed = read_sheet(SPREADSHEET_ID, HOURLY_RANGE)
    _validate_hourly_headers(refreshed)
    if not refreshed:
        raise RuntimeError("Hourly sheet unavailable after roster reconciliation")
    return refreshed


@router.get("/hourly")
def get_hourly_sheet(
    work_date: Optional[str] = Query(None, alias="date"),
    refresh: bool = Query(False),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    """Return all employee hourly task rows for a selected work date."""
    selected_date, today = _resolve_hourly_date(work_date)

    try:
        with _hourly_sync_lock:
            # Reuse one live snapshot for validation and roster reconciliation.
            _sheet_id, raw = _ensure_hourly_tab_locked(
                force_refresh=refresh, live_read=selected_date == today,
            )
            if selected_date == today:
                raw = _reconcile_hourly_today_locked(selected_date, raw)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Hourly sheet unavailable: {e}")

    account_is_active = _hourly_user_is_active(user)
    is_admin = str(user.get("role", "")).lower() == "admin"
    current_employee_id = _parse_hourly_employee_id(user.get("id"))
    data_rows = []
    for sheet_row, values in enumerate(raw[1:], start=2):
        padded = (list(values) + [""] * len(HOURLY_HEADERS))[:len(HOURLY_HEADERS)]
        if str(padded[HOURLY_COL_WORK_DATE]).strip() != selected_date:
            continue
        # Only the AI Team roster is shown, even if older rows exist for
        # other accounts from before the roster was restricted.
        if not _hourly_employee_allowed(padded[0]):
            continue
        # NOTE: rows are matched by roster NAME only (never by employee id) â€”
        # sheet rows written by another environment (live vs local) carry that
        # environment's account ids, and everyone must still see them.
        employee_id = _parse_hourly_employee_id(
            padded[HOURLY_COL_EMPLOYEE_ID]
        )
        data_rows.append(
            {
                "sheet_row": sheet_row,
                "employee_id": employee_id,
                "values": padded[:HOURLY_PUBLIC_COLUMN_COUNT],
                # Admins can edit every roster row â€” including one that has no
                # linked account yet (e.g. a member whose login isn't created);
                # members can edit their own row only.
                "can_edit": (
                    account_is_active
                    and (
                        is_admin
                        or (employee_id is not None and employee_id == current_employee_id)
                    )
                ),
            }
        )

    # Hide stray EMPTY duplicate rows (e.g. a second "keshav" auto-written
    # before the roster fix). Rows with task content are ALWAYS shown â€” so an
    # intentional extra row added via "+ Add Row" is never hidden. When every
    # row of a name is empty, only the earliest one is shown.
    def _row_content_count(row: dict) -> int:
        return sum(1 for cell in row["values"][1:HOURLY_PUBLIC_COLUMN_COUNT] if str(cell).strip())

    rows_by_first: dict[str, list[dict]] = {}
    for row in data_rows:
        first = str(row["values"][0]).strip().split(" ")[0].lower()
        rows_by_first.setdefault(first, []).append(row)

    deduped_rows: list[dict] = []
    for entries in rows_by_first.values():
        with_content = [r for r in entries if _row_content_count(r) > 0]
        if with_content:
            deduped_rows.extend(with_content)
        else:
            deduped_rows.append(min(entries, key=lambda r: r["sheet_row"]))

    # Fixed roster display order: prerna, yash, abhishek, keshav, shailesh, shehbaz.
    deduped_rows.sort(
        key=lambda row: (_hourly_roster_order(row["values"][0]), row["sheet_row"]),
    )

    return {
        "spreadsheet_id": SPREADSHEET_ID,
        "sheet_tab": HOURLY_SHEET_TAB,
        "date": selected_date,
        "today": today,
        "headers": HOURLY_HEADERS[:HOURLY_PUBLIC_COLUMN_COUNT],
        "rows": deduped_rows,
        # The full fixed roster (all 6 names, account id when one exists) so
        # the "+ Add Row" picker always offers every member â€” even one whose
        # row was deleted or who has no login account yet.
        "roster": [
            {"employee_id": employee_id, "name": name}
            for employee_id, name in _get_active_hourly_staff()
        ],
    }


class HourlyCellUpdate(BaseModel):
    sheet_row: int
    # None for a roster row without a linked account (admin-editable only)
    employee_id: Optional[int] = None
    col_index: int
    value: str
    work_date: str


@router.put("/hourly/cell")
def update_hourly_cell(
    data: HourlyCellUpdate,
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Safely update one owned hourly task-description cell."""
    if not _hourly_user_is_active(user):
        raise HTTPException(
            status_code=403,
            detail="Inactive accounts cannot edit hourly task rows",
        )

    selected_date, _today = _resolve_hourly_date(data.work_date)
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Header row is not editable")
    if data.col_index not in HOURLY_EDITABLE_COLS:
        raise HTTPException(
            status_code=403,
            detail="Only the hourly task columns B through L can be edited",
        )
    if len(data.value) > 5000:
        raise HTTPException(
            status_code=400,
            detail="Hourly task description cannot exceed 5000 characters",
        )

    from services.sheets import read_sheet, write_sheet

    try:
        with _hourly_sync_lock:
            _ensure_hourly_tab_locked(
                force_refresh=True,
                load_full_history=False,
            )
            row_range = (
                f"'{HOURLY_SHEET_TAB}'!"
                f"A{data.sheet_row}:N{data.sheet_row}"
            )
            raw_row = read_sheet(SPREADSHEET_ID, row_range)
            if not raw_row or not raw_row[0]:
                raise HTTPException(status_code=404, detail="Hourly row not found")

            padded = (
                list(raw_row[0]) + [""] * len(HOURLY_HEADERS)
            )[:len(HOURLY_HEADERS)]
            stored_date = str(padded[HOURLY_COL_WORK_DATE]).strip()
            if stored_date != selected_date:
                raise HTTPException(
                    status_code=409,
                    detail="Hourly row does not belong to the requested work date",
                )

            target_employee_id = _parse_hourly_employee_id(
                padded[HOURLY_COL_EMPLOYEE_ID]
            )
            is_admin = str(user.get("role", "")).lower() == "admin"
            current_employee_id = _parse_hourly_employee_id(user.get("id"))

            if target_employee_id is None:
                # Roster row without a linked account (e.g. member has no
                # login yet) â€” only admins may fill it in.
                if not is_admin:
                    raise HTTPException(
                        status_code=403,
                        detail="Only admins can edit a row without a linked account",
                    )
            else:
                if target_employee_id != data.employee_id:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "Hourly row identity changed; refresh before saving"
                        ),
                    )
                if not is_admin and data.employee_id != current_employee_id:
                    raise HTTPException(
                        status_code=403,
                        detail="You can only edit your own hourly task row",
                    )

            column = _col_letter(data.col_index)
            cell_ref = f"'{HOURLY_SHEET_TAB}'!{column}{data.sheet_row}"
            write_sheet(
                SPREADSHEET_ID,
                cell_ref,
                [[data.value]],
                value_input_option="RAW",
            )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Hourly sheet write failed: {e}")

    return {
        "ok": True,
        "cell": cell_ref,
        "employee_id": data.employee_id,
        "value": data.value,
        "work_date": selected_date,
    }


class HourlyRowDelete(BaseModel):
    sheet_row: int
    # None for a roster row without a linked account (identity still verified)
    employee_id: Optional[int] = None
    work_date: str


@router.post("/hourly/row/delete")
def delete_hourly_row(
    data: HourlyRowDelete,
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Delete one hourly work-log row from the sheet (admin only).

    The target row's stored work date and employee identity are re-verified
    right before deletion so a stale row index can never remove the wrong row.
    """
    if str(user.get("role", "")).lower() != "admin":
        raise HTTPException(status_code=403, detail="Only admins can delete hourly rows")
    if data.sheet_row < 2:
        raise HTTPException(status_code=400, detail="Header row cannot be deleted")

    selected_date, _today = _resolve_hourly_date(data.work_date)

    from services.sheets import batch_update, get_sheet_id_by_title, read_sheet

    try:
        with _hourly_sync_lock:
            _ensure_hourly_tab_locked(force_refresh=True, load_full_history=False)

            row_range = (
                f"'{HOURLY_SHEET_TAB}'!"
                f"A{data.sheet_row}:N{data.sheet_row}"
            )
            raw_row = read_sheet(SPREADSHEET_ID, row_range)
            if not raw_row or not raw_row[0]:
                raise HTTPException(status_code=404, detail="Hourly row not found")

            padded = (
                list(raw_row[0]) + [""] * len(HOURLY_HEADERS)
            )[:len(HOURLY_HEADERS)]
            stored_date = str(padded[HOURLY_COL_WORK_DATE]).strip()
            if stored_date != selected_date:
                raise HTTPException(
                    status_code=409,
                    detail="Hourly row does not belong to the requested work date",
                )
            target_employee_id = _parse_hourly_employee_id(
                padded[HOURLY_COL_EMPLOYEE_ID]
            )
            if target_employee_id != data.employee_id:
                raise HTTPException(
                    status_code=409,
                    detail="Hourly row identity changed; refresh before deleting",
                )

            sheet_id = get_sheet_id_by_title(SPREADSHEET_ID, HOURLY_SHEET_TAB)
            if sheet_id is None:
                raise HTTPException(status_code=500, detail="Hourly tab not found")

            batch_update(SPREADSHEET_ID, [{
                "deleteDimension": {
                    "range": {
                        "sheetId": sheet_id,
                        "dimension": "ROWS",
                        "startIndex": data.sheet_row - 1,  # 0-based, inclusive
                        "endIndex": data.sheet_row,        # exclusive
                    }
                }
            }])
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Hourly row delete failed: {e}")

    return {
        "ok": True,
        "deleted_row": data.sheet_row,
        "employee_id": data.employee_id,
        "work_date": selected_date,
    }


class HourlyRowAdd(BaseModel):
    # Either the account id of a roster member, or (for a roster member with
    # no login account yet, e.g. Shehbaz) the roster name.
    employee_id: Optional[int] = None
    employee_name: Optional[str] = None
    work_date: Optional[str] = None


@router.post("/hourly/row")
def add_hourly_row(
    data: HourlyRowAdd,
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
    edit: dict = Depends(authz.require_permission(authz.SOP_EDIT)),
):
    """Append an extra hourly row for a roster member (mirrors the AI Team + row).

    Admins may add a row for anyone on the roster; a member may add one for
    themselves. Only the canonical fixed AI Team roster is accepted â€” a row
    can also be added by roster NAME for a member without a login account.
    """
    from services.sheets import append_sheet_rows

    selected_date, _today = _resolve_hourly_date(data.work_date)

    if not _hourly_user_is_active(user):
        raise HTTPException(status_code=403, detail="Inactive accounts cannot add hourly rows")
    is_admin = str(user.get("role", "")).lower() == "admin"
    current_employee_id = _parse_hourly_employee_id(user.get("id"))

    staff = _get_active_hourly_staff()
    row_employee_id: Optional[int] = None
    name: Optional[str] = None
    if data.employee_id is not None:
        match = next(((eid, n) for eid, n in staff if eid == data.employee_id), None)
        if not match:
            raise HTTPException(status_code=400, detail="Employee is not part of the hourly roster")
        row_employee_id, name = match
    elif data.employee_name and data.employee_name.strip():
        first = data.employee_name.strip().split(" ")[0].lower()
        match = next(
            ((eid, n) for eid, n in staff if str(n).strip().split(" ")[0].lower() == first),
            None,
        )
        if not match:
            raise HTTPException(status_code=400, detail="Employee is not part of the hourly roster")
        row_employee_id, name = match
    else:
        raise HTTPException(status_code=400, detail="employee_id or employee_name is required")

    if not is_admin and (row_employee_id is None or row_employee_id != current_employee_id):
        raise HTTPException(status_code=403, detail="You can only add rows for yourself")

    try:
        with _hourly_sync_lock:
            _ensure_hourly_tab_locked(load_full_history=False)
            append_sheet_rows(
                SPREADSHEET_ID,
                HOURLY_RANGE,
                [[name] + [""] * 11 + [selected_date, str(row_employee_id) if row_employee_id is not None else ""]],
                value_input_option="RAW",
            )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Hourly row add failed: {e}")

    return {"ok": True, "employee_id": row_employee_id, "work_date": selected_date}


EMPLOYEE_RANKING_REVIEW_EMPLOYEES = ("Abhishek", "Keshav", "Shailesh")
EMPLOYEE_RANKING_REVIEWERS = ("Prerna", "Yash")


class EmployeeRankingReviewUpdate(BaseModel):
    review_date: str
    employee_name: str
    reviewer: str
    redo_tasks: int = 0
    refused_tasks: int = 0
    repeated_reminders: int = 0
    notes: str = ""


def _ensure_employee_ranking_reviews_table(conn) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS tdo_sop_employee_ranking_reviews (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            review_date TEXT NOT NULL,
            employee_name TEXT NOT NULL,
            reviewer TEXT NOT NULL,
            redo_tasks INTEGER NOT NULL DEFAULT 0,
            refused_tasks INTEGER NOT NULL DEFAULT 0,
            repeated_reminders INTEGER NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT '',
            updated_by INTEGER,
            updated_at TEXT NOT NULL,
            UNIQUE(review_date, employee_name, reviewer)
        )
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_tdo_sop_employee_ranking_reviews_date
            ON tdo_sop_employee_ranking_reviews(review_date)
        """
    )


def _validate_employee_ranking_review(data: EmployeeRankingReviewUpdate) -> str:
    try:
        selected = datetime.strptime(data.review_date, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Review date must be YYYY-MM-DD")

    if data.employee_name not in EMPLOYEE_RANKING_REVIEW_EMPLOYEES:
        raise HTTPException(status_code=400, detail="Invalid employee")
    if data.reviewer not in EMPLOYEE_RANKING_REVIEWERS:
        raise HTTPException(status_code=400, detail="Invalid reviewer")
    if min(data.redo_tasks, data.refused_tasks, data.repeated_reminders) < 0:
        raise HTTPException(status_code=400, detail="Review counts cannot be negative")
    if len(data.notes) > 2000:
        raise HTTPException(status_code=400, detail="Review notes cannot exceed 2000 characters")
    return selected.isoformat()


@router.get("/employee-ranking-reviews")
def get_employee_ranking_reviews(
    review_date: str = Query(..., description="Friday manager review date"),
    user: dict = Depends(require_admin),
):
    del user
    try:
        selected = datetime.strptime(review_date, "%Y-%m-%d").date().isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail="Review date must be YYYY-MM-DD")

    with get_db() as conn:
        _ensure_employee_ranking_reviews_table(conn)
        rows = conn.execute(
            """
            SELECT review_date, employee_name, reviewer, redo_tasks, refused_tasks,
                   repeated_reminders, notes, updated_by, updated_at
            FROM tdo_sop_employee_ranking_reviews
            WHERE review_date = ?
            """,
            (selected,),
        ).fetchall()

    saved = {(row["employee_name"], row["reviewer"]): dict(row) for row in rows}
    reviews = []
    for employee_name in EMPLOYEE_RANKING_REVIEW_EMPLOYEES:
        for reviewer in EMPLOYEE_RANKING_REVIEWERS:
            reviews.append(
                saved.get(
                    (employee_name, reviewer),
                    {
                        "review_date": selected,
                        "employee_name": employee_name,
                        "reviewer": reviewer,
                        "redo_tasks": 0,
                        "refused_tasks": 0,
                        "repeated_reminders": 0,
                        "notes": "",
                        "updated_by": None,
                        "updated_at": "",
                    },
                )
            )

    return {
        "review_date": selected,
        "employees": list(EMPLOYEE_RANKING_REVIEW_EMPLOYEES),
        "reviewers": list(EMPLOYEE_RANKING_REVIEWERS),
        "reviews": reviews,
    }


@router.put("/employee-ranking-reviews")
def update_employee_ranking_review(
    data: EmployeeRankingReviewUpdate,
    user: dict = Depends(require_admin),
):
    selected = _validate_employee_ranking_review(data)
    updated_at = datetime.utcnow().replace(microsecond=0).isoformat() + "Z"
    notes = data.notes.strip()

    with get_db(write=True) as conn:
        _ensure_employee_ranking_reviews_table(conn)
        conn.execute(
            """
            INSERT INTO tdo_sop_employee_ranking_reviews (
                review_date, employee_name, reviewer, redo_tasks, refused_tasks,
                repeated_reminders, notes, updated_by, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(review_date, employee_name, reviewer) DO UPDATE SET
                redo_tasks = excluded.redo_tasks,
                refused_tasks = excluded.refused_tasks,
                repeated_reminders = excluded.repeated_reminders,
                notes = excluded.notes,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
            """,
            (
                selected,
                data.employee_name,
                data.reviewer,
                int(data.redo_tasks),
                int(data.refused_tasks),
                int(data.repeated_reminders),
                notes,
                user.get("id"),
                updated_at,
            ),
        )

    return {
        "ok": True,
        "review": {
            "review_date": selected,
            "employee_name": data.employee_name,
            "reviewer": data.reviewer,
            "redo_tasks": int(data.redo_tasks),
            "refused_tasks": int(data.refused_tasks),
            "repeated_reminders": int(data.repeated_reminders),
            "notes": notes,
            "updated_by": user.get("id"),
            "updated_at": updated_at,
        },
    }


# â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
#  CUSTOMER SERVICE INSIGHTS â€” Freshdesk Manager Log spreadsheet
#  Powers the Customer Service department view on the TDO SOP page:
#    â€¢ KPI row 1 â†’ "Common Issues Summary" tab (ticket counts by category)
#    â€¢ KPI row 2 â†’ "Repeat Questions" tab (top repeated questions)
#    â€¢ Table     â†’ "Issues & Anomalies" tab (detected issues + fixes)
#  Each tab is written per analysis run (same Run Timestamp on every row
#  of a run), so we always serve the LATEST run to avoid duplicates.
# â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
CS_INSIGHTS_SPREADSHEET_ID = "1ed4hPSt2KKPD4Y4-hnyZVk7OySDODewPuzriSsF5d5E"
CS_COMMON_ISSUES_TAB = "Common Issues Summary"
CS_REPEAT_QUESTIONS_TAB = "Repeat Questions"
CS_ISSUES_ANOMALIES_TAB = "Issues & Anomalies"
CS_INSIGHTS_MAX_ROWS = 2000


def _cs_norm_header(value: str) -> str:
    """Normalize a header cell for tolerant matching ('Run Timestamp' â†’ 'runtimestamp')."""
    return "".join(ch for ch in str(value or "").lower() if ch.isalnum())


def _cs_col_letter(index: int) -> str:
    if index < 0:
        return ""
    result = ""
    while index >= 0:
        result = chr(65 + (index % 26)) + result
        index = (index // 26) - 1
    return result


def _cs_read_tab(tab: str, refresh: bool) -> tuple[list[str], list[list[str]]]:
    """Read one tab of the Freshdesk Manager Log sheet â†’ (headers, data rows)."""
    from services.sheets import read_sheet_cached

    range_name = f"'{tab}'!A1:ZZ{CS_INSIGHTS_MAX_ROWS}"
    raw = read_sheet_cached(CS_INSIGHTS_SPREADSHEET_ID, range_name, force_refresh=refresh)
    if not raw:
        return [], []
    headers = [str(h or "").strip() for h in raw[0]]
    rows = [r for r in raw[1:] if any(str(c or "").strip() for c in r)]
    return headers, rows


def _cs_col(headers: list[str], keyword: str) -> int:
    """Find a column index by normalized keyword; -1 when missing."""
    kw = _cs_norm_header(keyword)
    for i, h in enumerate(headers):
        if kw in _cs_norm_header(h):
            return i
    return -1


def _cs_cell(row: list[str], idx: int) -> str:
    return str(row[idx]).strip() if 0 <= idx < len(row) else ""


def _cs_int(value: str) -> int:
    try:
        return int(float(str(value).strip() or 0))
    except (TypeError, ValueError):
        return 0


def _cs_parse_date(value: str) -> Optional[date_type]:
    s = str(value or '').strip()
    if not s:
        return None
    iso = s[:10]
    for fmt, candidate in (
        ('%Y-%m-%d', iso),
        ('%m/%d/%Y', s),
        ('%m/%d/%y', s),
        ('%b-%d-%Y', s),
        ('%b %d, %Y', s),
        ('%B %d, %Y', s),
    ):
        try:
            return datetime.strptime(candidate, fmt).date()
        except ValueError:
            pass
    return None


def _cs_resolve_date_range(days: Optional[int], date_from: Optional[str], date_to: Optional[str]) -> tuple[Optional[date_type], Optional[date_type]]:
    start = _cs_parse_date(date_from or '')
    end = _cs_parse_date(date_to or '')
    if start and not end:
        end = date_type.today()
    if end and not start:
        start = end
    if not start and not end and days:
        safe_days = max(1, min(int(days), 3650))
        end = date_type.today()
        start = end - timedelta(days=safe_days - 1)
    return start, end


def _cs_row_in_date_range(headers: list[str], row: list[str], start: Optional[date_type], end: Optional[date_type], primary_keyword: str = 'date') -> bool:
    if not start and not end:
        return True
    candidates = []
    c_primary = _cs_col(headers, primary_keyword)
    c_run = _cs_col(headers, 'run timestamp')
    if c_primary >= 0:
        candidates.append(c_primary)
    if c_run >= 0 and c_run not in candidates:
        candidates.append(c_run)
    for idx in candidates:
        parsed = _cs_parse_date(_cs_cell(row, idx))
        if parsed:
            if start and parsed < start:
                return False
            if end and parsed > end:
                return False
            return True
    return False


def _cs_latest_run_rows(headers: list[str], rows: list[list[str]]) -> tuple[str, list[list[str]]]:
    """Keep only the rows belonging to the most recent Run Timestamp.

    Timestamps are 'YYYY-MM-DD HH:MM UTC' strings, so lexicographic max is
    also the chronological max.  If the column is missing, all rows pass.
    """
    c_run = _cs_col(headers, "run timestamp")
    if c_run < 0:
        return "", rows
    runs = [_cs_cell(r, c_run) for r in rows if _cs_cell(r, c_run)]
    if not runs:
        return "", rows
    latest = max(runs)
    return latest, [r for r in rows if _cs_cell(r, c_run) == latest]


@router.get("/cs-insights")
def get_cs_insights(
    refresh: bool = Query(False),
    days: Optional[int] = Query(None, ge=1),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    user: dict = Depends(require_section(["tdo_sop", "sop"])),
):
    """Customer Service insights (KPIs + issues table) from the Freshdesk Manager Log sheet."""
    # â”€â”€ KPI row 1: Common Issues Summary â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    range_start, range_end = _cs_resolve_date_range(days, date_from, date_to)

    common_issues: list[dict] = []
    common_run = ""
    try:
        headers, rows = _cs_read_tab(CS_COMMON_ISSUES_TAB, refresh)
        c_cat, c_cnt = _cs_col(headers, "category"), _cs_col(headers, "count")
        rows = [r for r in rows if _cs_row_in_date_range(headers, r, range_start, range_end, 'run timestamp')]
        common_run, latest_rows = _cs_latest_run_rows(headers, rows)
        for r in latest_rows:
            category = _cs_cell(r, c_cat)
            if category:
                common_issues.append({"category": category, "count": _cs_int(_cs_cell(r, c_cnt))})
        common_issues.sort(key=lambda x: x["count"], reverse=True)
    except Exception as e:
        print(f"[cs-insights] Common Issues Summary read failed: {e}")

    # â”€â”€ KPI row 2: Repeat Questions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    repeat_questions: list[dict] = []
    repeat_run = ""
    try:
        headers, rows = _cs_read_tab(CS_REPEAT_QUESTIONS_TAB, refresh)
        c_rank = _cs_col(headers, "rank")
        c_cat = _cs_col(headers, "category")
        c_q = _cs_col(headers, "question")
        c_a = _cs_col(headers, "answer")
        c_cnt = _cs_col(headers, "count")
        rows = [r for r in rows if _cs_row_in_date_range(headers, r, range_start, range_end, 'run timestamp')]
        repeat_run, latest_rows = _cs_latest_run_rows(headers, rows)
        for r in latest_rows:
            question = _cs_cell(r, c_q)
            if question:
                repeat_questions.append({
                    "rank": _cs_int(_cs_cell(r, c_rank)),
                    "category": _cs_cell(r, c_cat),
                    "question": question,
                    "answer": _cs_cell(r, c_a),
                    "count": _cs_int(_cs_cell(r, c_cnt)),
                })
        repeat_questions.sort(key=lambda x: (x["rank"] or 999, -x["count"]))
    except Exception as e:
        print(f"[cs-insights] Repeat Questions read failed: {e}")

    # â”€â”€ Table: Issues & Anomalies (full sheet sync â€” every row) â”€â”€
    issues: list[dict] = []
    issues_run = ""
    issues_columns: list[dict] = []
    try:
        headers, rows = _cs_read_tab(CS_ISSUES_ANOMALIES_TAB, refresh)
        max_width = max(len(headers), max((len(row) for row in rows), default=0))
        issues_columns = [
            {
                "name": str(headers[i]).strip() if i < len(headers) else "",
                "col_index": i,
                "letter": _cs_col_letter(i),
            }
            for i in range(max_width)
            if (i < len(headers) and str(headers[i]).strip()) or any(i < len(r) and str(r[i]).strip() for r in rows)
        ]
        c_run = _cs_col(headers, "run timestamp")
        c_date = _cs_col(headers, "date")
        c_tag = _cs_col(headers, "tag")
        c_item = _cs_col(headers, "item")
        c_cause = _cs_col(headers, "cause")
        c_fix = _cs_col(headers, "suggested fix")
        c_link = _cs_col(headers, "ticket link")
        c_status = _cs_col(headers, "status")

        # Mirror the sheet 1:1 â€” every logged row is shown, newest first,
        # with its run timestamp so repeated runs are distinguishable.
        for sheet_row, r in enumerate(rows, start=2):
            if not _cs_row_in_date_range(headers, r, range_start, range_end, 'date'):
                continue
            values = [str(r[col["col_index"]]).strip() if col["col_index"] < len(r) else "" for col in issues_columns]
            row_data = {
                "sheet_row": sheet_row,
                "run_timestamp": _cs_cell(r, c_run),
                "date": _cs_cell(r, c_date),
                "tag": _cs_cell(r, c_tag),
                "item": _cs_cell(r, c_item),
                "cause": _cs_cell(r, c_cause),
                "suggested_fix": _cs_cell(r, c_fix),
                "ticket_link": _cs_cell(r, c_link),
                "status": _cs_cell(r, c_status),
                "values": values,
            }
            for col, value in zip(issues_columns, values):
                name = str(col.get("name") or "").strip()
                if name:
                    row_data[name] = value
                row_data[f"__col_{col['col_index']}"] = value
            issues.append(row_data)
        issues.sort(key=lambda x: (x["date"], x["run_timestamp"]), reverse=True)
        issues_run = max((x["run_timestamp"] for x in issues if x["run_timestamp"]), default="")
    except Exception as e:
        print(f"[cs-insights] Issues & Anomalies read failed: {e}")

    return {
        "spreadsheet_id": CS_INSIGHTS_SPREADSHEET_ID,
        "common_issues": common_issues,
        "common_issues_total": sum(x["count"] for x in common_issues),
        "common_issues_run": common_run,
        "repeat_questions": repeat_questions,
        "repeat_questions_run": repeat_run,
        "issues_columns": issues_columns,
        "issues": issues,
        "issues_run": issues_run,
    }
