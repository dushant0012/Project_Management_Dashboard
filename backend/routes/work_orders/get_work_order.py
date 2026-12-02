# Loaded with the other parts of this package. Names defined above are shared.


@router.get("/{id}", response_model=WorkOrderOut)
def get_work_order(id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        row = conn.execute("""
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule,
                   w.department_id,
                   w.imported_from,
                   w.time_spent_minutes,
                   w.pending_reason,
                   w.started_at,
                   w.completed_at,
                   CASE
                       WHEN w.status = 'completed' AND w.completed_at IS NOT NULL AND EXISTS (
                           SELECT 1 FROM work_order_activity a
                           WHERE a.work_order_id = w.sqlid AND a.action = 'status_change' AND a.new_value = 'in_progress'
                       ) THEN MAX(1, CAST(ROUND((julianday(w.completed_at) - julianday((
                           SELECT a.timestamp FROM work_order_activity a
                           WHERE a.work_order_id = w.sqlid AND a.action = 'status_change' AND a.new_value = 'in_progress'
                           ORDER BY datetime(a.timestamp) DESC, a.sqlid DESC LIMIT 1
                       ))) * 1440) AS INTEGER))
                       ELSE w.actual_time_minutes
                   END AS actual_time_minutes,
                   w.amount_target,
                   w.amount_done,
                   w.amount_unit,
                   w.progress_percent,
                   w.sop_id,
                   w.sop_version_id,
                   w.sop_run_id
            FROM work_orders w
            WHERE w.sqlid = ?
        """, (id,)).fetchone()
        
    if not row:
        raise HTTPException(status_code=404, detail="Work order not found")
        
    with get_db() as conn:

        ctx_assignee_ids = [
            r["user_id"]
            for r in conn.execute(
                "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
            ).fetchall()
        ]

    _enforce_work_order(
        authorizer, authz.WORK_ORDER_VIEW,
        _wo_ctx(row, ctx_assignee_ids),
    )

    return _work_order_response(authorizer, row, ctx_assignee_ids)


@router.patch("/{id}/status", response_model=WorkOrderOut)
def update_work_order_status(id: int, data: WorkOrderStatusUpdate, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    user = authorizer.user
    valid_statuses = {"open", "in_progress", "on_hold", "completed", "pending_approval"}

    if data.status not in valid_statuses:
        raise HTTPException(status_code=400, detail="Invalid status")
        
    with get_db() as conn:
        cursor = conn.cursor()

        wo = cursor.execute("SELECT status, created_by, department_id, created_at, started_at, amount_target, amount_done, amount_unit, progress_percent FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = [a["user_id"] for a in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        _enforce_work_order(authorizer, authz.WORK_ORDER_UPDATE_STATUS, _wo_ctx(wo, assignees))

        if data.status == "completed":
            incomplete_required = cursor.execute(
                "SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = ? AND is_required = 1 AND is_completed = 0",
                (id,)
            ).fetchone()[0]
            if incomplete_required > 0:
                raise HTTPException(status_code=400, detail="Cannot complete task: mandatory checklist items are not done.")

        # Business rule (module owner): reopening a completed task is admin-only.
        if wo["status"] == "completed" and user["role"] != "admin":
            raise HTTPException(
                status_code=403,
                detail="Only an admin can reopen a completed task."
            )

        old_status = wo["status"]
        now = current_iso_time()
        
        updates = ["status = ?", "updated_at = ?"]
        params = [data.status, now]
        time_spent_minutes = getattr(data, "time_spent_minutes", None)
        pending_reason = getattr(data, "pending_reason", None)
        amount_target = getattr(data, "amount_target", None)
        amount_done = getattr(data, "amount_done", None)
        amount_unit = getattr(data, "amount_unit", None)
        progress_percent = getattr(data, "progress_percent", None)
        if time_spent_minutes is not None:
            updates.append("time_spent_minutes = ?")
            params.append(time_spent_minutes)
        if pending_reason is not None:
            updates.append("pending_reason = ?")
            params.append(pending_reason)
        if amount_target is not None:
            updates.append("amount_target = ?")
            params.append(amount_target)
        if amount_done is not None:
            updates.append("amount_done = ?")
            params.append(amount_done)
        if amount_unit is not None:
            updates.append("amount_unit = ?")
            params.append(amount_unit)
        if amount_target is not None or amount_done is not None or progress_percent is not None:
            next_target = amount_target if amount_target is not None else wo["amount_target"]
            next_done = amount_done if amount_done is not None else wo["amount_done"]
            updates.append("progress_percent = ?")
            params.append(calculate_progress_percent(next_done, next_target, progress_percent))
        if data.status == "in_progress" and old_status != "in_progress":
            updates.append("started_at = ?")
            params.append(now)
        if data.status == "completed" and old_status != "completed":
            completed_at = now
            latest_progress = cursor.execute(
                """
                SELECT timestamp
                FROM work_order_activity
                WHERE work_order_id = ? AND action = 'status_change' AND new_value = 'in_progress'
                ORDER BY datetime(timestamp) DESC, sqlid DESC
                LIMIT 1
                """,
                (id,),
            ).fetchone()
            started_at = (latest_progress["timestamp"] if latest_progress else None) or wo["started_at"] or completed_at
            actual_minutes = calculate_actual_minutes(started_at, completed_at)
            updates.append("completed_at = ?")
            params.append(completed_at)
            updates.append("actual_time_minutes = ?")
            params.append(actual_minutes)
            if not wo["started_at"]:
                updates.append("started_at = ?")
                params.append(started_at)
        elif old_status == "completed" and data.status != "completed":
            updates.append("completed_at = NULL")
            updates.append("actual_time_minutes = 0")
            if data.status != "in_progress":
                updates.append("started_at = NULL")
        params.append(id)
        
        # §19: status transitions are audited (same transaction, rollback-safe).
        record_audit(
            user=user, action="work_order.status_change", resource_type="work_order",
            resource_id=str(id), old_value=old_status, new_value=data.status,
            reason="Work order status changed",
            conn=cursor,
        )

        cursor.execute(f"UPDATE work_orders SET {', '.join(updates)} WHERE sqlid = ?", params)
        
        display_id = cursor.execute("SELECT display_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()["display_id"]
        
        assignee_ids = [r["user_id"] for r in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        creator = cursor.execute("SELECT created_by FROM work_orders WHERE sqlid = ?", (id,)).fetchone()["created_by"]
        
        notify_users = set(assignee_ids + [creator])
        if user["id"] in notify_users:
            notify_users.remove(user["id"])
            
        for uid in notify_users:
            create_notification(cursor, uid, id, "status_change", f"{user['name']} changed status of {display_id} to {data.status}")

        
        cursor.execute("""
            INSERT INTO work_order_activity (work_order_id, user_id, action, old_value, new_value, note, timestamp)
            VALUES (?, ?, 'status_change', ?, ?, ?, ?)
        """, (id, user["id"], old_status, data.status, data.note, now))
        _sync_sop_bundle_from_work_order(conn, id, user)
        
        row = cursor.execute("""
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule,
                   w.department_id,
                   w.imported_from,
                   w.time_spent_minutes,
                   w.pending_reason,
                   w.started_at,
                   w.completed_at,
                   w.actual_time_minutes,
                   w.amount_target,
                   w.amount_done,
                   w.amount_unit,
                   w.progress_percent
            FROM work_orders w
            WHERE w.sqlid = ?
        """, (id,)).fetchone()

    return _work_order_response(authorizer, row, assignee_ids)


@router.patch("/{id}", response_model=WorkOrderOut)
def update_work_order(id: int, data: WorkOrderUpdate, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    admin = authorizer.user
    with get_db() as conn:
        cursor = conn.cursor()
        wo = cursor.execute("SELECT * FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignee_ids = [a["user_id"] for a in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        ctx = _wo_ctx(wo, assignee_ids)
        _enforce_work_order(authorizer, authz.WORK_ORDER_UPDATE, ctx)
        if data.assignees is not None and set(data.assignees) != set(assignee_ids):
            _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, ctx)
            _validate_work_order_assignees(authorizer, set(data.assignees) - set(assignee_ids))

        updates = []
        params = []
        
        if data.title is not None:
            updates.append("title = ?")
            params.append(data.title)
        if data.description is not None:
            updates.append("description = ?")
            params.append(data.description)
        if data.assignees is not None:
            old_assignee_ids = set(
                r["user_id"] for r in cursor.execute(
                    "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
                ).fetchall()
            )
            # §19: assignment changes are audited (before the mutation).
            if old_assignee_ids != set(data.assignees):
                record_audit(
                    user=admin, action="work_order.assign", resource_type="work_order",
                    resource_id=str(id),
                    old_value=sorted(old_assignee_ids), new_value=sorted(data.assignees),
                    reason="Work order assignment changed",
                    conn=cursor,
                )
            cursor.execute("DELETE FROM work_order_assignees WHERE work_order_id = ?", (id,))
            for uid in data.assignees:
                cursor.execute("INSERT INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)", (id, uid))

            new_assignee_ids = set(data.assignees) - old_assignee_ids
            if new_assignee_ids:
                new_assignees = list(resolve_user_identities(new_assignee_ids).values())
                admin_email = admin.get("email", "")
                dashboard_url = f"{settings.FRONTEND_URL}/work-orders"
                now = current_iso_time()
                for assignee in new_assignees:
                    dept_name = None
                    if assignee["department_id"]:
                        dept_row = cursor.execute(
                            "SELECT name FROM departments WHERE id = ?", (assignee["department_id"],)
                        ).fetchone()
                        if dept_row:
                            dept_name = dept_row["name"]
                    wo_keys = set(wo.keys())
                    send_work_order_assignment_email(
                        to_email=assignee["email"],
                        to_name=assignee["name"],
                        wo_title=wo["title"],
                        wo_display_id=wo["display_id"],
                        wo_description=wo["description"] if "description" in wo_keys else None,
                        wo_priority=(wo["priority"] if "priority" in wo_keys and wo["priority"] else "medium"),
                        wo_status=(wo["status"] if "status" in wo_keys and wo["status"] else "open"),
                        wo_deadline=wo["deadline"] if "deadline" in wo_keys else None,
                        wo_created_at=(wo["created_at"] if "created_at" in wo_keys and wo["created_at"] else now),
                        assigned_by_name=admin.get("name", "Admin"),
                        assigned_by_email=admin_email,
                        employee_department=dept_name,
                        dashboard_url=dashboard_url,
                    )
        if data.priority is not None:
            updates.append("priority = ?")
            params.append(data.priority)
        if data.deadline is not None:
            updates.append("deadline = ?")
            params.append(data.deadline)
        if data.time_spent_minutes is not None:
            updates.append("time_spent_minutes = ?")
            params.append(data.time_spent_minutes)
        if data.pending_reason is not None:
            updates.append("pending_reason = ?")
            params.append(data.pending_reason)
        if data.started_at is not None:
            updates.append("started_at = ?")
            params.append(data.started_at)
        if data.actual_time_minutes is not None:
            updates.append("actual_time_minutes = ?")
            params.append(data.actual_time_minutes)
            
        if data.amount_target is not None:
            updates.append("amount_target = ?")
            params.append(data.amount_target)
        if data.amount_done is not None:
            updates.append("amount_done = ?")
            params.append(data.amount_done)
        if data.amount_unit is not None:
            updates.append("amount_unit = ?")
            params.append(data.amount_unit)
        if data.amount_target is not None or data.amount_done is not None or data.progress_percent is not None:
            next_target = data.amount_target if data.amount_target is not None else wo["amount_target"]
            next_done = data.amount_done if data.amount_done is not None else wo["amount_done"]
            updates.append("progress_percent = ?")
            params.append(calculate_progress_percent(next_done, next_target, data.progress_percent))
            
        assignees_updated = data.assignees is not None
        if not updates and not assignees_updated:
            raise HTTPException(status_code=400, detail="No fields to update")
            
        now = current_iso_time()
        updates.append("updated_at = ?")
        params.append(now)
        params.append(id)
        
        set_clause = ", ".join(updates)
        cursor.execute(f"UPDATE work_orders SET {set_clause} WHERE sqlid = ?", params)
        
        display_id = wo["display_id"]
        assignee_ids = [r["user_id"] for r in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        for uid in assignee_ids:
            if uid != admin["id"]:
                create_notification(cursor, uid, id, "updated", f"{display_id} was updated by an admin")

        
        cursor.execute("""
            INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp)
            VALUES (?, ?, 'updated', ?)
        """, (id, admin["id"], now))
        _sync_sop_bundle_from_work_order(conn, id, admin)
        
        row = cursor.execute("""
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule,
                   w.department_id,
                   w.imported_from,
                   w.time_spent_minutes,
                   w.pending_reason,
                   w.started_at,
                   w.completed_at,
                   w.actual_time_minutes,
                   w.amount_target,
                   w.amount_done,
                   w.amount_unit,
                   w.progress_percent
            FROM work_orders w
            WHERE w.sqlid = ?
        """, (id,)).fetchone()

    return _work_order_response(authorizer, row, assignee_ids)


@router.delete("/{id}")
def delete_work_order(id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    user = authorizer.user
    with get_db() as conn:
        cursor = conn.cursor()
        wo = cursor.execute("SELECT created_by, title, display_id, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")

        assignees = cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()
        _enforce_work_order(authorizer, authz.WORK_ORDER_DELETE, _wo_ctx(wo, [a["user_id"] for a in assignees]))

        # Fail-closed audit barrier before the destructive mutation.
        record_audit(
            user=user, action="work_order.delete", resource_type="work_order",
            resource_id=str(id),
            new_value={"title": wo["title"], "display_id": wo["display_id"], "created_by": wo["created_by"]},
            reason="Work order deleted",
        )

        cursor.execute("DELETE FROM work_order_subtasks WHERE work_order_id = ?", (id,))
        cursor.execute("DELETE FROM work_order_assignees WHERE work_order_id = ?", (id,))
        cursor.execute("DELETE FROM work_order_comments WHERE work_order_id = ?", (id,))
        cursor.execute("DELETE FROM work_orders WHERE sqlid = ?", (id,))
        
    # Delete files on disk
    upload_dir = Path(__file__).parent.parent / "uploads" / "work_orders" / str(id)
    if upload_dir.exists() and upload_dir.is_dir():
        shutil.rmtree(upload_dir)
        
    return {"message": "deleted"}


def _attachment_category(work_order, user, requested: Optional[str]) -> str:
    """Determine the asset bucket for an attachment.
    - requested: explicit 'assigned' / 'employee' if the client supplied it.
    - Otherwise infer: admin or work-order creator -> 'assigned'; assignees -> 'employee'."""
    if requested in ("assigned", "employee"):
        return requested
    return "assigned" if (user["role"] == "admin" or (work_order and work_order["created_by"] == user["id"])) else "employee"


def _check_attachment_access(conn, id: int, user: dict, permission="work_order.upload"):
    wo = conn.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found")
    assignees = conn.execute(
        "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
    ).fetchall()
    _enforce_work_order(authz.Authorizer(user), permission, _wo_ctx(wo, [a["user_id"] for a in assignees]))
    return wo


def _attachment_out_query(conn, attach_id: int):
    return conn.execute("""
        SELECT a.sqlid as id, a.work_order_id, a.filename, a.file_path, a.file_size, a.uploaded_at, a.uploaded_by,
               COALESCE(a.category, 'assigned') as category,
               u.name as uploaded_by_name
        FROM work_order_attachments a
        LEFT JOIN users u ON a.uploaded_by = u.id
        WHERE a.sqlid = ?
    """, (attach_id,)).fetchone()


def _evidence_kind_for_attachment(filename: str, file_path: str) -> str:
    name = (filename or "").lower()
    value = f"{filename or ''} {file_path or ''}".lower()
    if "docs.google.com/spreadsheets" in value:
        return "sheet"
    if any(token in value for token in ("docs.google.com/document", "docs.google.com/presentation")):
        return "document"
    if "reference link" in name:
        return "other"
    if any(token in name for token in ("video", "loom", "youtube", "vimeo")):
        return "video"
    if any(token in name for token in ("image", "photo", "screenshot", "picture", "thumbnail")):
        return "screenshot"
    if any(ext in value for ext in (".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv")):
        return "document"
    if any(token in value for token in (".mp4", ".mov", ".webm", ".ogg", ".m4v", "youtube.com", "youtu.be", "vimeo.com", "loom.com", "streamable.com", "wistia.com")):
        return "video"
    if any(token in value for token in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", "drive.google.com/file/d/", "drive.google.com/open?id=", "drive.google.com/uc?", "drive.google.com/thumbnail?", "googleusercontent.com", "dropbox.com")):
        return "screenshot"
    return "other"


def _mirror_attachment_to_task_evidence(conn, work_order_id: int, attachment_id: int, user_id: int) -> None:
    try:
        wo = conn.execute("SELECT task_id FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
        task_id = wo["task_id"] if wo and "task_id" in wo.keys() else None
        if not task_id:
            return

        att = conn.execute(
            "SELECT filename, file_path, file_size, uploaded_at FROM work_order_attachments WHERE sqlid = ?",
            (attachment_id,),
        ).fetchone()
        if not att:
            return

        caption = f"{TASK_EVIDENCE_MIRROR_CAPTION_PREFIX}{attachment_id}"
        exists = conn.execute(
            "SELECT id FROM task_evidence WHERE task_id = ? AND caption = ? LIMIT 1",
            (task_id, caption),
        ).fetchone()
        if exists:
            return

        file_path = att["file_path"] or ""
        filename = att["filename"] or "Attachment"
        is_external = file_path.startswith("http://") or file_path.startswith("https://")
        conn.execute(
            "INSERT INTO task_evidence"
            " (task_id, context, kind, file_path, external_url, filename, file_size, caption, uploaded_by, uploaded_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                task_id,
                "general",
                _evidence_kind_for_attachment(filename, file_path),
                None if is_external else file_path,
                file_path if is_external else None,
                filename,
                att["file_size"] or 0,
                caption,
                user_id,
                att["uploaded_at"] or current_iso_time(),
            ),
        )
    except Exception as exc:
        print(f"[TaskTrackerMirror] Attachment evidence sync skipped: {exc}")


def _delete_mirrored_task_evidence(conn, work_order_id: int, attachment_id: int) -> None:
    try:
        wo = conn.execute("SELECT task_id FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
        task_id = wo["task_id"] if wo and "task_id" in wo.keys() else None
        if not task_id:
            return
        conn.execute(
            "DELETE FROM task_evidence WHERE task_id = ? AND caption = ?",
            (task_id, f"{TASK_EVIDENCE_MIRROR_CAPTION_PREFIX}{attachment_id}"),
        )
    except Exception as exc:
        print(f"[TaskTrackerMirror] Attachment evidence delete skipped: {exc}")


@router.post("/{id}/attachments", response_model=AttachmentOut)
async def upload_attachment(id: int, file: UploadFile = File(...), category: Optional[str] = Form(None), user: dict = Depends(get_current_user)):
    with get_db() as conn:
        wo = _check_attachment_access(conn, id, user)

    # Sanitize filename
    base_name = os.path.basename(file.filename or "uploaded_file")
    safe_filename = re.sub(r"[^a-zA-Z0-9_\-\.]", "_", base_name)
    if not safe_filename or safe_filename.startswith("."):
        safe_filename = f"attachment_{int(datetime.now(timezone.utc).timestamp())}"

    upload_dir = Path(__file__).parent.parent / "uploads" / "work_orders" / str(id)
    upload_dir.mkdir(parents=True, exist_ok=True)

    file_path = upload_dir / safe_filename

    # Read file to save and get size
    content = await file.read()
    file_size = len(content)
    with open(file_path, "wb") as f:
        f.write(content)

    relative_path = f"/uploads/work_orders/{id}/{safe_filename}"
    now = current_iso_time()
    cat = _attachment_category(wo, user, category)

    with get_db() as conn:
        cursor = conn.cursor()
        # §19: restricted evidence/upload operations are audited.
        record_audit(
            user=user, action="work_order.upload", resource_type="work_order",
            resource_id=str(id), new_value={"filename": safe_filename, "file_size": file_size},
            reason="Attachment uploaded",
            conn=cursor,
        )
        cursor.execute("""
            INSERT INTO work_order_attachments (work_order_id, uploaded_by, filename, file_path, file_size, uploaded_at, category)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (id, user["id"], safe_filename, relative_path, file_size, now, cat))

        attach_id = cursor.lastrowid

        cursor.execute("""
            INSERT INTO work_order_activity (work_order_id, user_id, action, new_value, timestamp)
            VALUES (?, ?, 'attachment_added', ?, ?)
        """, (id, user["id"], safe_filename, now))

        _sync_work_order_attachments_to_designer_pipeline(cursor, id)
        _mirror_attachment_to_task_evidence(conn, id, attach_id, user["id"])
        _sync_sop_bundle_from_work_order(conn, id, user)
        row = _attachment_out_query(cursor, attach_id)

    return dict(row)

class AttachmentUrlCreate(BaseModel):
    url: str
    title: Optional[str] = None
    category: Optional[str] = None


@router.post("/{id}/attachments/url", response_model=AttachmentOut)
def add_attachment_url(id: int, data: AttachmentUrlCreate, user: dict = Depends(get_current_user)):
    url = (data.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="URL is required")
    title = (data.title or "").strip() or url
    now = current_iso_time()
    with get_db() as conn:
        cursor = conn.cursor()
        wo = _check_attachment_access(cursor, id, user)
        cat = _attachment_category(wo, user, data.category)
        cursor.execute("""
            INSERT INTO work_order_attachments (work_order_id, uploaded_by, filename, file_path, file_size, uploaded_at, category)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (id, user["id"], title, url, 0, now, cat))
        attach_id = cursor.lastrowid

        cursor.execute("""
            INSERT INTO work_order_activity (work_order_id, user_id, action, new_value, timestamp)
            VALUES (?, ?, 'attachment_added', ?, ?)
        """, (id, user["id"], title, now))

        _sync_work_order_attachments_to_designer_pipeline(cursor, id)
        _mirror_attachment_to_task_evidence(conn, id, attach_id, user["id"])
        _sync_sop_bundle_from_work_order(conn, id, user)
        row = _attachment_out_query(cursor, attach_id)
    return dict(row)


def _sync_designer_employee_assets_to_work_order(conn, work_order_id: int, user: dict) -> None:
    try:
        pipeline_item = conn.execute(
            "SELECT task_assets FROM designer_pipeline_items WHERE source_work_order_id = ? LIMIT 1",
            (work_order_id,),
        ).fetchone()
        raw_assets = pipeline_item["task_assets"] if pipeline_item and "task_assets" in pipeline_item.keys() else None
        if not raw_assets:
            return

        parsed = json.loads(raw_assets)
        if not isinstance(parsed, dict):
            return

        existing = {
            str(row["file_path"] or "").strip().lower()
            for row in conn.execute(
                "SELECT file_path FROM work_order_attachments WHERE work_order_id = ?",
                (work_order_id,),
            ).fetchall()
        }
        changed = False
        for bucket in ("images", "videos"):
            items = parsed.get(bucket)
            if not isinstance(items, list):
                continue
            for index, asset in enumerate(items):
                if not isinstance(asset, dict):
                    continue
                if str(asset.get("id") or "").startswith("wo-att-"):
                    continue
                url = str(asset.get("url") or "").strip()
                if not url or url.lower().startswith(("data:", "blob:")):
                    continue
                key = url.lower()
                if key in existing:
                    continue
                name = str(asset.get("name") or "").strip() or ("Employee Video" if bucket == "videos" else "Employee Image")
                uploaded_at = str(asset.get("addedAt") or "").strip() or current_iso_time()
                conn.execute(
                    """
                    INSERT INTO work_order_attachments (work_order_id, uploaded_by, filename, file_path, file_size, uploaded_at, category)
                    VALUES (?, ?, ?, ?, ?, ?, 'employee')
                    """,
                    (work_order_id, user["id"], name, url, 0, uploaded_at),
                )
                existing.add(key)
                changed = True
        if changed:
            _sync_sop_bundle_from_work_order(conn, work_order_id, user)
    except Exception as exc:
        print(f"[TaskTrackerMirror] Designer employee asset backfill skipped: {exc}")

@router.get("/{id}/attachments", response_model=List[AttachmentOut])
def list_attachments(id: int, category: Optional[str] = Query(None), user: dict = Depends(get_current_user)):
    with get_db() as conn:
        wo = _check_attachment_access(conn, id, user, authz.WORK_ORDER_VIEW)

        assignee_ids = [row["user_id"] for row in conn.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        if _work_order_access(authz.Authorizer(user), "work_order.upload", _wo_ctx(wo, assignee_ids)).allowed:
            _sync_designer_employee_assets_to_work_order(conn, id, user)
            _sync_work_order_attachments_to_designer_pipeline(conn, id)

        sql = """
            SELECT a.sqlid as id, a.work_order_id, a.filename, a.file_path, a.file_size, a.uploaded_at, a.uploaded_by,
                   COALESCE(a.category, 'assigned') as category,
                   u.name as uploaded_by_name
            FROM work_order_attachments a
            LEFT JOIN users u ON a.uploaded_by = u.id
            WHERE a.work_order_id = ?
        """
        params: List = [id]
        if category in ("assigned", "employee"):
            sql += " AND COALESCE(a.category, 'assigned') = ?"
            params.append(category)
        sql += " ORDER BY a.uploaded_at DESC"

        rows = conn.execute(sql, params).fetchall()
    return [dict(r) for r in rows]

@router.delete("/{id}/attachments/{attachment_id}")
def delete_attachment(id: int, attachment_id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        cursor = conn.cursor()
        wo = cursor.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()
        _enforce_work_order(
            authorizer, "work_order.delete_attachment",
            _wo_ctx(wo, [a["user_id"] for a in assignees]),
        )

        attachment = cursor.execute(
            "SELECT sqlid, filename, file_path, uploaded_by, COALESCE(category, 'assigned') as category FROM work_order_attachments WHERE sqlid = ? AND work_order_id = ?",
            (attachment_id, id),
        ).fetchone()
        if not attachment:
            raise HTTPException(status_code=404, detail="Attachment not found")
        if (
            authorizer.user.get("role") not in ("admin", "manager")
            and wo["created_by"] != authorizer.user["id"]
            and (attachment["category"] != "employee" or attachment["uploaded_by"] != authorizer.user["id"])
        ):
            raise HTTPException(status_code=403, detail="Employees can delete only their own employee assets")

        # §19: attachment deletion is audited (important deletion).
        record_audit(
            user=authorizer.user, action="work_order.attachment_delete", resource_type="work_order",
            resource_id=str(id),
            new_value={"attachment_id": attachment_id, "filename": attachment["filename"]},
            reason="Attachment deleted",
            conn=cursor,
        )
        cursor.execute("DELETE FROM work_order_attachments WHERE sqlid = ? AND work_order_id = ?", (attachment_id, id))
        _sync_work_order_attachments_to_designer_pipeline(cursor, id)
        _delete_mirrored_task_evidence(conn, id, attachment_id)
        _sync_sop_bundle_from_work_order(conn, id, authorizer.user)
        cursor.execute(
            """
            INSERT INTO work_order_activity (work_order_id, user_id, action, old_value, timestamp)
            VALUES (?, ?, 'attachment_deleted', ?, ?)
            """,
            (id, authorizer.user["id"], attachment["filename"], current_iso_time()),
        )

    file_path = str(attachment["file_path"] or "")
    if file_path.startswith("/uploads/work_orders/"):
        upload_root = (Path(__file__).parent.parent / "uploads" / "work_orders").resolve()
        disk_path = (Path(__file__).parent.parent / file_path.lstrip("/")).resolve()
        try:
            if disk_path.is_file() and upload_root in disk_path.parents:
                disk_path.unlink()
        except OSError:
            pass

    return {"message": "deleted"}


@router.get("/{id}/activity", response_model=List[ActivityOut])
def list_activity(id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        wo = conn.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = conn.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()
        _enforce_work_order(
            authorizer, authz.WORK_ORDER_VIEW,
            _wo_ctx(wo, [a["user_id"] for a in assignees]),
        )

        rows = conn.execute("""
            SELECT a.sqlid as id, a.work_order_id, a.action, a.old_value, a.new_value, a.note, a.timestamp,
                   a.user_id
            FROM work_order_activity a
            WHERE a.work_order_id = ?
            ORDER BY a.timestamp DESC
        """, (id,)).fetchall()
        names = _hitl_name_map({r["user_id"] for r in rows if r["user_id"]})
        result = []
        for r in rows:
            d = dict(r)
            d["user_name"] = names.get(r["user_id"], "") if r["user_id"] else None
            result.append(d)
        return result


# Ã¢â€â‚¬Ã¢â€â‚¬ Archive Endpoints Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Archive Endpoints â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


@router.patch("/{id}/archive", response_model=WorkOrderOut)
def archive_work_order(id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    admin = authorizer.user
    now = current_iso_time()
    with get_db() as conn:
        cursor = conn.cursor()
        wo = cursor.execute("SELECT sqlid, title, created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")

        assignee_ids = [a["user_id"] for a in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        _enforce_work_order(authorizer, authz.WORK_ORDER_MANAGE, _wo_ctx(wo, assignee_ids))

        record_audit(user=admin, action="work_order.archive", resource_type="work_order",
                     resource_id=str(id), new_value={"title": wo["title"]}, reason="Work order archived")

        cursor.execute("UPDATE work_orders SET is_archived = 1, updated_at = ? WHERE sqlid = ?", (now, id))
        cursor.execute("INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp) VALUES (?, ?, 'archived', ?)", (id, admin["id"], now))
        
        row = cursor.execute("""
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule,
                   w.department_id,
                   w.imported_from
            FROM work_orders w
            WHERE w.sqlid = ?
        """, (id,)).fetchone()
        assignee_ids = [r["user_id"] for r in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]

    return _work_order_response(authorizer, row, assignee_ids)

@router.patch("/{id}/unarchive", response_model=WorkOrderOut)
def unarchive_work_order(id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    admin = authorizer.user
    now = current_iso_time()
    with get_db() as conn:
        cursor = conn.cursor()
        wo = cursor.execute("SELECT sqlid, title, created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")

        assignee_ids = [a["user_id"] for a in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]
        _enforce_work_order(authorizer, authz.WORK_ORDER_MANAGE, _wo_ctx(wo, assignee_ids))

        record_audit(user=admin, action="work_order.unarchive", resource_type="work_order",
                     resource_id=str(id), new_value={"title": wo["title"]}, reason="Work order unarchived")

        cursor.execute("UPDATE work_orders SET is_archived = 0, updated_at = ? WHERE sqlid = ?", (now, id))
        cursor.execute("INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp) VALUES (?, ?, 'unarchived', ?)", (id, admin["id"], now))
        
        row = cursor.execute("""
            SELECT w.sqlid as id, COALESCE(w.display_id, printf('WO-%03d', w.sqlid)) as display_id, w.is_archived, w.title, w.description, w.created_by, w.priority, w.status, w.deadline, w.created_at, w.updated_at,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid) as attachment_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'assigned') as assigned_asset_count,
                   (SELECT COUNT(*) FROM work_order_attachments WHERE work_order_id = w.sqlid AND category = 'employee') as employee_asset_count,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid) as subtask_total,
                   (SELECT COUNT(*) FROM work_order_subtasks WHERE work_order_id = w.sqlid AND is_completed = 1) as subtask_completed,
                   w.recurrence_rule,
                   w.department_id,
                   w.imported_from
            FROM work_orders w
            WHERE w.sqlid = ?
        """, (id,)).fetchone()
        assignee_ids = [r["user_id"] for r in cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()]

    return _work_order_response(authorizer, row, assignee_ids)



# Ã¢â€â‚¬Ã¢â€â‚¬ Comments Endpoints Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Comments Endpoints â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


@router.post("/{id}/comments", response_model=CommentOut)
def post_comment(id: int, data: CommentCreate, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    now = current_iso_time()
    with get_db() as conn:
        cursor = conn.cursor()
        wo = cursor.execute("SELECT sqlid, display_id, created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
            
        assignees = cursor.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)).fetchall()
        assignee_ids = [a["user_id"] for a in assignees]
        _enforce_work_order(authorizer, "work_order.comment", _wo_ctx(wo, assignee_ids))

        cursor.execute("INSERT INTO work_order_comments (work_order_id, user_id, message, created_at) VALUES (?, ?, ?, ?)", (id, authorizer.user["id"], data.message, now))
        comment_id = cursor.lastrowid
        
        cursor.execute("INSERT INTO work_order_activity (work_order_id, user_id, action, note, timestamp) VALUES (?, ?, 'comment', ?, ?)", (id, authorizer.user["id"], data.message, now))
        
        notify_users = set(assignee_ids + [wo["created_by"]])
        if authorizer.user["id"] in notify_users:
            notify_users.remove(authorizer.user["id"])

        for uid in notify_users:
            create_notification(cursor, uid, id, "comment", f"{authorizer.user['name']} commented on {wo['display_id']}")
            
        row = cursor.execute("""
            SELECT c.id, c.work_order_id, c.user_id, c.message, c.created_at
            FROM work_order_comments c
            WHERE c.id = ?
        """, (comment_id,)).fetchone()
    result = dict(row)
    # Commenter names come from the authoritative hitl.db (users_data), never
    # from the legacy app.db `users` table, which no longer holds current users
    # (Phase 4 report §). This was previously a 500 for authorized users.
    result["user_name"] = authorizer.user.get("name") or ""
    return result

@router.get("/{id}/comments", response_model=List[CommentOut])
def list_comments(id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        wo = conn.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = conn.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (id,)
        ).fetchall()
        _enforce_work_order(
            authorizer, authz.WORK_ORDER_VIEW,
            _wo_ctx(wo, [a["user_id"] for a in assignees]),
        )

        rows = conn.execute("""
            SELECT c.id, c.work_order_id, c.user_id, c.message, c.created_at
            FROM work_order_comments c
            WHERE c.work_order_id = ?
            ORDER BY c.created_at ASC
        """, (id,)).fetchall()

    # Resolve commenter names from the authoritative hitl.db (users_data)
    # instead of the legacy app.db `users` table (same 500 bug family as
    # post_comment). Deleted users render as empty names. ONE batched query.
    from database import get_user_db
    names = {}
    user_ids = {r["user_id"] for r in rows}
    if user_ids:
        placeholders = ",".join("?" for _ in user_ids)
        with get_user_db() as conn:
            for row in conn.execute(
                f"SELECT id, name FROM users_data WHERE id IN ({placeholders})",
                list(user_ids),
            ).fetchall():
                names[row["id"]] = row["name"] or ""
    return [{**dict(r), "user_name": names.get(r["user_id"], "")} for r in rows]

@router.delete("/{id}/comments/{comment_id}")
def delete_comment(id: int, comment_id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        cursor = conn.cursor()
        c = cursor.execute("SELECT user_id FROM work_order_comments WHERE id = ? AND work_order_id = ?", (comment_id, id)).fetchone()
        if not c:
            raise HTTPException(status_code=404, detail="Comment not found")

        # The resource owner for comment deletion is the comment author (OWNED scope).
        wo = cursor.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        ctx = _wo_ctx(wo, [])
        ctx["created_by"] = c["user_id"]
        _enforce_work_order(authorizer, "work_order.delete_comment", ctx)

        # §19: comment deletion is audited (important deletion).
        record_audit(
            user=authorizer.user, action="work_order.comment_delete", resource_type="work_order",
            resource_id=str(id), new_value={"comment_id": comment_id},
            reason="Comment deleted",
            conn=cursor,
        )
        cursor.execute("DELETE FROM work_order_comments WHERE id = ?", (comment_id,))
    return {"message": "deleted"}



# Ã¢â€â‚¬Ã¢â€â‚¬ Subtasks Endpoints Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Subtasks Endpoints â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


@router.get("/{work_order_id}/subtasks", response_model=List[SubtaskOut])
def list_subtasks(work_order_id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        wo = conn.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (work_order_id,)).fetchall()
        assignee_ids = [a["user_id"] for a in assignees]
        _enforce_work_order(authorizer, authz.WORK_ORDER_VIEW, _wo_ctx(wo, assignee_ids))
            
        rows = conn.execute("""
            SELECT s.id, s.work_order_id, s.title, s.is_completed, s.is_required, s.assigned_to,
                   s.deadline, s.start_date, s.priority, s.status, s.created_at, s.completed_at,
                   s.time_spent_minutes, s.pending_reason, s.started_at, s.actual_time_minutes,
                   s.amount_target, s.amount_done, s.amount_unit, s.progress_percent
            FROM work_order_subtasks s
            WHERE s.work_order_id = ?
            ORDER BY s.created_at ASC, s.id ASC
        """, (work_order_id,)).fetchall()
        names = _hitl_name_map({r["assigned_to"] for r in rows if r["assigned_to"]})
        
    result = []
    for r in rows:
        d = dict(r)
        d["assignee_name"] = names.get(r["assigned_to"], "") if r["assigned_to"] else None
        d["is_completed"] = bool(d["is_completed"])
        d["is_required"] = bool(d.get("is_required", 0))
        if not d.get("priority"):
            d["priority"] = "medium"
        if not d.get("status"):
            d["status"] = "completed" if d["is_completed"] else "open"
        result.append(d)
    return result

@router.post("/{work_order_id}/subtasks", response_model=SubtaskOut)
def create_subtask(work_order_id: int, data: SubtaskCreate, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        wo = conn.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (work_order_id,)).fetchall()
        assignee_ids = [a["user_id"] for a in assignees]
        _enforce_work_order(authorizer, "work_order.subtask", _wo_ctx(wo, assignee_ids))
        if data.assigned_to:
            _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, _wo_ctx(wo, assignee_ids))
            _validate_work_order_assignees(authorizer, [data.assigned_to])

        now = current_iso_time()
        initial_status = data.status or "open"
        is_comp = 1 if initial_status in ("completed", "done") else 0
        started_at = data.started_at or (now if initial_status in ("in_progress", "completed", "done") else None)
        completed_at = now if is_comp else None
        actual_time_minutes = calculate_actual_minutes(started_at, completed_at) if completed_at else 0
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO work_order_subtasks (work_order_id, title, assigned_to, deadline, start_date, priority, status, created_by, created_at, is_completed, completed_at, time_spent_minutes, pending_reason, started_at, actual_time_minutes, amount_target, amount_done, amount_unit, progress_percent)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (work_order_id, data.title, data.assigned_to, data.deadline, data.start_date, data.priority or "medium", initial_status, authorizer.user["id"], now, is_comp, completed_at, data.time_spent_minutes or 0, data.pending_reason, started_at, actual_time_minutes, data.amount_target or 0, data.amount_done or 0, data.amount_unit, calculate_progress_percent(data.amount_done, data.amount_target, data.progress_percent)))
        subtask_id = cursor.lastrowid
        # §19: subtask creation is audited (same transaction).
        record_audit(
            user=authorizer.user, action="work_order.subtask_create",
            resource_type="work_order", resource_id=str(work_order_id),
            new_value={"subtask_id": subtask_id, "title": data.title, "assigned_to": data.assigned_to},
            reason="Subtask created",
            conn=cursor,
        )
        _sync_sop_bundle_from_work_order(conn, work_order_id, authorizer.user)
        conn.commit()
        
        row = conn.execute("""
            SELECT s.id, s.work_order_id, s.title, s.is_completed, s.assigned_to, s.deadline, s.start_date, s.priority, s.status, s.created_at, s.completed_at, s.time_spent_minutes, s.pending_reason, s.started_at, s.actual_time_minutes, s.amount_target, s.amount_done, s.amount_unit, s.progress_percent
            FROM work_order_subtasks s
            WHERE s.id = ?
        """, (subtask_id,)).fetchone()
        names = _hitl_name_map({row["assigned_to"]} if row and row["assigned_to"] else set())
        
    d = dict(row)
    d["assignee_name"] = names.get(row["assigned_to"], "") if row["assigned_to"] else None
    d["is_completed"] = bool(d["is_completed"])
    if not d.get("priority"):
        d["priority"] = "medium"
    if not d.get("status"):
        d["status"] = "completed" if d["is_completed"] else "open"
    return d

@router.patch("/{work_order_id}/subtasks/{subtask_id}", response_model=SubtaskOut)
def update_subtask(work_order_id: int, subtask_id: int, data: SubtaskUpdate, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        wo = conn.execute("SELECT created_by, department_id FROM work_orders WHERE sqlid = ?", (work_order_id,)).fetchone()
        if not wo:
            raise HTTPException(status_code=404, detail="Work order not found")
        assignees = conn.execute("SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (work_order_id,)).fetchall()
        assignee_ids = [a["user_id"] for a in assignees]
        _enforce_work_order(authorizer, "work_order.subtask", _wo_ctx(wo, assignee_ids))
            
        cursor = conn.cursor()
        subtask = cursor.execute("SELECT * FROM work_order_subtasks WHERE id = ? AND work_order_id = ?", (subtask_id, work_order_id)).fetchone()
        if not subtask:
            raise HTTPException(status_code=404, detail="Subtask not found")
        if data.assigned_to is not None and (data.assigned_to or None) != subtask["assigned_to"]:
            _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, _wo_ctx(wo, assignee_ids))
            _validate_work_order_assignees(authorizer, [data.assigned_to] if data.assigned_to else [])
            
        updates = []
        params = []
        if data.title is not None:
            updates.append("title = ?")
            params.append(data.title)
        if data.status is not None:
            updates.append("status = ?")
            params.append(data.status)
            comp_flag = 1 if data.status in ("completed", "done") else 0
            updates.append("is_completed = ?")
            params.append(comp_flag)
            if comp_flag and not subtask["is_completed"]:
                completed_at = current_iso_time()
                started_at = subtask["started_at"] or completed_at
                updates.append("completed_at = ?")
                params.append(completed_at)
                updates.append("actual_time_minutes = ?")
                params.append(calculate_actual_minutes(started_at, completed_at))
                if not subtask["started_at"] and data.started_at is None:
                    updates.append("started_at = ?")
                    params.append(started_at)
            elif not comp_flag and subtask["is_completed"]:
                updates.append("completed_at = NULL")
                updates.append("actual_time_minutes = 0")
                if data.status == "in_progress" and data.started_at is None:
                    updates.append("started_at = ?")
                    params.append(current_iso_time())
                elif data.started_at is None:
                    updates.append("started_at = NULL")
            if data.status == "in_progress" and not subtask["is_completed"] and not subtask["started_at"] and data.started_at is None:
                updates.append("started_at = ?")
                params.append(current_iso_time())
        elif data.is_completed is not None:
            updates.append("is_completed = ?")
            params.append(1 if data.is_completed else 0)
            updates.append("status = ?")
            params.append("completed" if data.is_completed else "open")
            if data.is_completed and not subtask["is_completed"]:
                completed_at = current_iso_time()
                started_at = subtask["started_at"] or completed_at
                updates.append("completed_at = ?")
                params.append(completed_at)
                updates.append("actual_time_minutes = ?")
                params.append(calculate_actual_minutes(started_at, completed_at))
                if not subtask["started_at"] and data.started_at is None:
                    updates.append("started_at = ?")
                    params.append(started_at)
            elif not data.is_completed and subtask["is_completed"]:
                updates.append("completed_at = NULL")
                updates.append("actual_time_minutes = 0")
                if data.started_at is None:
                    updates.append("started_at = NULL")
        if data.assigned_to is not None:
            updates.append("assigned_to = ?")
            params.append(data.assigned_to if data.assigned_to != 0 else None)
        if data.deadline is not None:
            updates.append("deadline = ?")
            params.append(data.deadline)
        if data.start_date is not None:
            updates.append("start_date = ?")
            params.append(data.start_date)
        if data.priority is not None:
            updates.append("priority = ?")
            params.append(data.priority)
        if data.time_spent_minutes is not None:
            updates.append("time_spent_minutes = ?")
            params.append(data.time_spent_minutes)
        if data.pending_reason is not None:
            updates.append("pending_reason = ?")
            params.append(data.pending_reason)
        if data.started_at is not None:
            updates.append("started_at = ?")
            params.append(data.started_at)
        if data.actual_time_minutes is not None:
            updates.append("actual_time_minutes = ?")
            params.append(data.actual_time_minutes)
            
        if data.amount_target is not None:
            updates.append("amount_target = ?")
            params.append(data.amount_target)
        if data.amount_done is not None:
            updates.append("amount_done = ?")
            params.append(data.amount_done)
        if data.amount_unit is not None:
            updates.append("amount_unit = ?")
            params.append(data.amount_unit)
        if data.amount_target is not None or data.amount_done is not None or data.progress_percent is not None:
            next_target = data.amount_target if data.amount_target is not None else subtask["amount_target"]
            next_done = data.amount_done if data.amount_done is not None else subtask["amount_done"]
            updates.append("progress_percent = ?")
            params.append(calculate_progress_percent(next_done, next_target, data.progress_percent))
            
        if updates:
            # §19: subtask status/assignment changes are audited (same txn).
            if data.status is not None or data.assigned_to is not None or data.is_completed is not None:
                record_audit(
                    user=authorizer.user, action="work_order.subtask_update",
                    resource_type="work_order", resource_id=str(work_order_id),
                    old_value={"status": subtask["status"], "assigned_to": subtask["assigned_to"]},
                    new_value={
                        "status": data.status, "assigned_to": data.assigned_to,
                        "is_completed": data.is_completed,
                    },
                    reason="Subtask updated (status/assignment)",
                    conn=cursor,
                )
            params.append(subtask_id)
            params.append(work_order_id)
            cursor.execute(f"UPDATE work_order_subtasks SET {', '.join(updates)} WHERE id = ? AND work_order_id = ?", params)
            _sync_sop_bundle_from_work_order(conn, work_order_id, authorizer.user)
            conn.commit()
            
        row = conn.execute("""
            SELECT s.id, s.work_order_id, s.title, s.is_completed, s.assigned_to, s.deadline, s.start_date, s.priority, s.status, s.created_at, s.completed_at, s.time_spent_minutes, s.pending_reason, s.started_at, s.actual_time_minutes, s.amount_target, s.amount_done, s.amount_unit, s.progress_percent
            FROM work_order_subtasks s
            WHERE s.id = ?
        """, (subtask_id,)).fetchone()
        names = _hitl_name_map({row["assigned_to"]} if row and row["assigned_to"] else set())
        
    d = dict(row)
    d["assignee_name"] = names.get(row["assigned_to"], "") if row["assigned_to"] else None
    d["is_completed"] = bool(d["is_completed"])
    if not d.get("priority"):
        d["priority"] = "medium"
    if not d.get("status"):
        d["status"] = "completed" if d["is_completed"] else "open"
    return d

@router.delete("/{work_order_id}/subtasks/{subtask_id}")
def delete_subtask(work_order_id: int, subtask_id: int, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    with get_db() as conn:
        cursor = conn.cursor()
        # Single join query verifies the subtask exists and resolves its parent
        # work order (which also covers a nonexistent parent) and the parent's
        # creator for authorization Ã¢â‚¬â€ no N+1.
        subtask = cursor.execute("""
            SELECT s.id, s.work_order_id, w.created_by AS work_order_created_by, w.department_id
            FROM work_order_subtasks s
            JOIN work_orders w ON w.sqlid = s.work_order_id
            WHERE s.id = ?
        """, (subtask_id,)).fetchone()
        if not subtask:
            raise HTTPException(status_code=404, detail="Subtask not found")
        if subtask["work_order_id"] != work_order_id:
            raise HTTPException(status_code=404, detail="Subtask not found")

        assignees = cursor.execute(
            "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?", (work_order_id,)
        ).fetchall()
        _enforce_work_order(
            authorizer, "work_order.subtask",
            {
                "created_by": subtask["work_order_created_by"],
                "assignee_ids": [a["user_id"] for a in assignees],
                "department_id": subtask["department_id"],
            },
        )

        # §19: subtask deletion is audited (same transaction).
        record_audit(
            user=authorizer.user, action="work_order.subtask_delete",
            resource_type="work_order", resource_id=str(work_order_id),
            new_value={"subtask_id": subtask_id},
            reason="Subtask deleted",
            conn=cursor,
        )
        cursor.execute("DELETE FROM work_order_subtasks WHERE id = ?", (subtask_id,))
        _sync_sop_bundle_from_work_order(conn, work_order_id, authorizer.user)
        conn.commit()
    return {"message": "deleted"}



# Ã¢â€â‚¬Ã¢â€â‚¬ Import from URL Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Import from URL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


class ImportUrlRequest(BaseModel):
    url: str

@router.post("/import/url", response_model=ImportResult)
def import_work_orders_from_url(data: ImportUrlRequest, authorizer: "authz.Authorizer" = Depends(authz.get_authorizer)):
    admin = authorizer.user
    _enforce_work_order(authorizer, authz.WORK_ORDER_MANAGE)
    _enforce_work_order(authorizer, authz.WORK_ORDER_CREATE)
    url = data.url.strip()
    # Convert Google Sheets /edit or /view URLs to CSV export
    if "docs.google.com/spreadsheets" in url:
        if "/export" not in url:
            # Extract the sheet ID and build export URL
            m = re.search(r"/d/([a-zA-Z0-9_-]+)", url)
            if m:
                gid_match = re.search(r"[?&]gid=(\d+)", url)
                gid = gid_match.group(1) if gid_match else "0"
                url = f"https://docs.google.com/spreadsheets/d/{m.group(1)}/export?format=csv&gid={gid}"

    errors: list[str] = []
    imported = 0
    total_rows = 0

    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            content = resp.read().decode("utf-8-sig")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to download CSV: {e}")

    reader = csv.DictReader(io.StringIO(content))
    now = current_iso_time()

    with get_db() as conn:
        cursor = conn.cursor()

        # Cache assignee resolution per unique field (avoids N+1); identity from
        # authoritative hitl.db users_data.
        assignee_cache: dict[str, list[int]] = {}

        def _resolve_assignees(field: str) -> list[int]:
            key = field.lower()
            if key in assignee_cache:
                return assignee_cache[key]
            ids: list[int] = []
            with get_user_db() as uconn:
                rows = uconn.execute(
                    "SELECT id FROM users_data WHERE email = ? OR name = ?",
                    (field, field)
                ).fetchall()
                ids = [r["id"] for r in rows]
            assignee_cache[key] = ids
            return ids

        for row in reader:
            total_rows += 1
            title = (row.get("title") or row.get("Title") or "").strip()
            if not title:
                errors.append(f"Row {total_rows}: missing title")
                continue

            description = (row.get("description") or row.get("Description") or "").strip()
            priority = (row.get("priority") or row.get("Priority") or "medium").strip().lower()
            if priority not in ("low", "medium", "high", "urgent"):
                priority = "medium"
            deadline = (row.get("deadline") or row.get("Deadline") or "").strip() or None
            assignee_field = (row.get("assignee") or row.get("Assignee") or row.get("assignee_email") or row.get("Assignee Email") or "").strip()

            # Resolve assignee to user IDs by email or name (hitl.db users_data)
            assignee_ids: list[int] = []
            if assignee_field:
                assignee_ids = _resolve_assignees(assignee_field)

            try:
                ctx = {"created_by": admin["id"], "assignee_ids": assignee_ids, "department_id": None}
                _enforce_work_order(authorizer, authz.WORK_ORDER_MANAGE, ctx)
                _enforce_work_order(authorizer, authz.WORK_ORDER_CREATE, ctx)
                if assignee_ids:
                    _enforce_work_order(authorizer, authz.WORK_ORDER_ASSIGN, ctx)
                    _validate_work_order_assignees(authorizer, assignee_ids)
                cursor.execute("""
                    INSERT INTO work_orders (title, description, created_by, priority, status, deadline, created_at, updated_at, imported_from)
                    VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)
                """, (title, description, admin["id"], priority, deadline, now, now, url))
                wo_id = cursor.lastrowid

                for uid in assignee_ids:
                    cursor.execute("INSERT OR IGNORE INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)", (wo_id, uid))

                display_id = f"WO-{wo_id:03d}"
                cursor.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))

                cursor.execute("""
                    INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp)
                    VALUES (?, ?, 'imported', ?)
                """, (wo_id, admin["id"], now))

                imported += 1
            except Exception as e:
                errors.append(f"Row {total_rows} '{title}': {e}")

        record_audit(
            user=admin, action="work_order.import", resource_type="work_order",
            new_value={"source_url": url, "total_rows": total_rows, "imported": imported},
            reason="Bulk import of work orders from URL",
        )

        conn.commit()

    return ImportResult(total_rows=total_rows, imported=imported, skipped=total_rows - imported, errors=errors)



# Ã¢â€â‚¬Ã¢â€â‚¬ Notifications Endpoints Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

# â”€â”€ Notifications Endpoints â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


notif_router = APIRouter(prefix="/api/notifications", tags=["Notifications"])

@notif_router.get("/", response_model=List[NotificationOut])
def list_notifications(user: dict = Depends(get_current_user)):
    with get_db() as conn:
        rows = conn.execute("""
            SELECT n.id, n.work_order_id, n.type, n.message, n.is_read, n.created_at,
                   w.title as work_order_title, w.display_id as work_order_display_id
            FROM notifications n
            LEFT JOIN work_orders w ON n.work_order_id = w.sqlid
            WHERE n.user_id = ?
            ORDER BY n.created_at DESC
            LIMIT 50
        """, (user["id"],)).fetchall()
    return [dict(r) for r in rows]

@notif_router.patch("/{id}/read")
def mark_notification_read(id: int, user: dict = Depends(get_current_user)):
    with get_db(write=True) as conn:
        conn.execute("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?", (id, user["id"]))
    return {"message": "marked read"}

@notif_router.patch("/read-all")
def mark_all_notifications_read(user: dict = Depends(get_current_user)):
    with get_db(write=True) as conn:
        conn.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0", (user["id"],))
    return {"message": "marked all read"}

@notif_router.patch("/work-order/{work_order_id}/read")
def mark_work_order_notifications_read(work_order_id: int, user: dict = Depends(get_current_user)):
    with get_db(write=True) as conn:
        conn.execute(
            "UPDATE notifications SET is_read = 1 WHERE work_order_id = ? AND user_id = ? AND is_read = 0",
            (work_order_id, user["id"])
        )
    return {"message": "work order notifications marked read"}

@notif_router.get("/unread-count")
def get_unread_count(user: dict = Depends(get_current_user)):
    with get_db() as conn:
        count = conn.execute("SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND is_read = 0", (user["id"],)).fetchone()["cnt"]
    return {"count": count}

















        






