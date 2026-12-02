# Loaded with the other parts of this package. Names defined above are shared.
from __future__ import annotations


def _rollup_verification_status(statuses: Iterable[str]) -> str:
    values = [str(value) for value in statuses if value != "excluded"]
    if not values:
        return "not_checked"
    if all(value == "verified" for value in values):
        return "verified_live"
    if any(value == "stale" for value in values):
        return "stale"
    if any(value == "verified" for value in values):
        return "partial"
    if any(value in {"mismatch", "missing", "ambiguous"} for value in values):
        return "mismatch"
    return "not_checked"


def _comparison_status(counts: dict[str, Any]) -> str:
    total = int(counts.get("comparison_total") or counts.get("changes") or 0)
    if not total:
        return "not_started"
    if int(counts.get("baseline_errors") or 0):
        return "errors"
    if int(counts.get("baseline_blocked") or 0):
        return "blocked"
    if int(counts.get("baseline_pending") or 0):
        return "incomplete"
    if int(counts.get("baseline_mismatches") or 0) or int(counts.get("baseline_missing") or 0):
        return "gaps_found"
    return "no_gaps"


def refresh_batch_states(batch_id: int | None = None) -> None:
    ensure_vendor_coverage_schema()
    with get_db(write=True) as conn:
        batches = conn.execute(
            "SELECT * FROM vendor_work_batches WHERE excluded=0" + (" AND id=?" if batch_id else ""),
            ((batch_id,) if batch_id else ()),
        ).fetchall()
        for batch in batches:
            terminal_placeholders = ",".join("?" for _ in TERMINAL_ACTIVITY_STATUSES)
            conn.execute(
                f"""
                UPDATE vendor_expected_changes
                   SET execution_status=CASE
                       WHEN COALESCE((SELECT status FROM viktor_product_activity WHERE id=viktor_activity_id),'not_started')='completed'
                           THEN 'completed'
                       WHEN COALESCE((SELECT status FROM viktor_product_activity WHERE id=viktor_activity_id),'not_started') IN ('queued','running')
                           THEN 'running'
                       WHEN COALESCE((SELECT status FROM viktor_product_activity WHERE id=viktor_activity_id),'not_started') IN ({terminal_placeholders})
                           THEN 'failed'
                       ELSE execution_status
                   END,
                       updated_at=CASE WHEN viktor_activity_id IS NOT NULL THEN datetime('now') ELSE updated_at END
                 WHERE batch_id=? AND viktor_activity_id IS NOT NULL
                """,
                (*sorted(TERMINAL_ACTIVITY_STATUSES), batch["id"]),
            )
            state = conn.execute(
                f"""
                SELECT COUNT(c.id) AS changes,
                       SUM(CASE WHEN a.status IN ('queued','running') THEN 1 ELSE 0 END) AS activity_running,
                       SUM(CASE WHEN a.status='completed' THEN 1 ELSE 0 END) AS activity_completed,
                       SUM(CASE WHEN c.viktor_activity_id IS NULL OR a.id IS NULL OR a.status='not_started' THEN 1 ELSE 0 END) AS activity_not_started,
                       SUM(CASE WHEN a.status IN ({terminal_placeholders}) THEN 1 ELSE 0 END) AS activity_terminal,
                       SUM(CASE WHEN c.verification_status<>'excluded' THEN 1 ELSE 0 END) AS verification_total,
                       SUM(CASE WHEN c.verification_status='verified' THEN 1 ELSE 0 END) AS verification_verified,
                       SUM(CASE WHEN c.verification_status='stale' THEN 1 ELSE 0 END) AS verification_stale,
                       SUM(CASE WHEN c.verification_status IN ('mismatch','missing','ambiguous') THEN 1 ELSE 0 END) AS verification_mismatch,
                       SUM(CASE WHEN c.issue_code IS NOT NULL AND c.approval_status<>'excluded' THEN 1 ELSE 0 END) AS issues,
                       SUM(CASE WHEN c.execution_status NOT IN ('completed','excluded') AND c.approval_status<>'excluded' THEN 1 ELSE 0 END) AS incomplete
                  FROM vendor_expected_changes c
                  LEFT JOIN viktor_product_activity a ON a.id=c.viktor_activity_id
                 WHERE c.batch_id=?
                """,
                (*sorted(TERMINAL_ACTIVITY_STATUSES), batch["id"]),
            ).fetchone()
            total = int(state["changes"] or 0)
            if not total:
                continue
            if int(state["activity_running"] or 0):
                viktor_status = "running"
            elif int(state["activity_completed"] or 0):
                completed_or_new = int(state["activity_completed"] or 0) + int(state["activity_not_started"] or 0)
                viktor_status = "completed" if completed_or_new == total else "partial"
            elif int(state["activity_terminal"] or 0):
                viktor_status = "failed"
            else:
                viktor_status = str(batch["viktor_status"] or "not_started")
            verification_total = int(state["verification_total"] or 0)
            if verification_total and int(state["verification_verified"] or 0) == verification_total:
                verification = "verified_live"
            elif int(state["verification_stale"] or 0):
                verification = "stale"
            elif int(state["verification_verified"] or 0):
                verification = "partial"
            elif int(state["verification_mismatch"] or 0):
                verification = "mismatch"
            else:
                verification = "not_checked"
            issue_count = int(state["issues"] or 0)
            received_complete = int(not int(state["incomplete"] or 0))
            if verification == "verified_live":
                status = "verified_live"
            elif issue_count:
                status = "needs_review"
            elif batch["blocker"]:
                status = "blocked"
            elif viktor_status == "completed":
                status = "viktor_completed"
            elif batch["approval_status"] == "approved":
                status = "ready"
            else:
                status = "pending_review"
            conn.execute(
                """
                UPDATE vendor_work_batches
                SET status=?,viktor_status=?,verification_status=?,received_complete=?,updated_at=datetime('now')
                WHERE id=?
                """,
                (status, viktor_status, verification, received_complete, batch["id"]),
            )


def _new_pipeline_stages() -> list[dict[str, Any]]:
    return [
        {"id": "freshdesk", "label": "Freshdesk attachment", "status": "pending", "message": "Waiting to start"},
        {"id": "parse", "label": "Viktor JSON", "status": "pending", "message": "Waiting for attachment"},
        {"id": "shopify", "label": "Verify and commit", "status": "pending", "message": "Waiting for staged JSON"},
    ]


PIPELINE_STAGE_IDS = tuple(stage["id"] for stage in _new_pipeline_stages())


def _pipeline_out(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    try:
        item["stages"] = json.loads(item.pop("stages_json") or "[]")
    except (TypeError, json.JSONDecodeError):
        item["stages"] = _new_pipeline_stages()
    terminal = {"success", "partial", "failed", "cancelled", "skipped"}
    item["progress_percent"] = round(
        100 * sum(stage.get("status") in terminal for stage in item["stages"]) / max(len(item["stages"]), 1)
    )
    # ponytail: cancelled_at is the canonical cancellation marker so existing
    # SQLite databases do not need a risky table rebuild just to relax the old status CHECK.
    if item.get("cancelled_at"):
        item["status"] = "cancelled"
    elif item.get("cancel_requested_at") and item.get("status") in {"queued", "running"}:
        item["status"] = "cancelling"
    item["replace_existing"] = bool(item.get("replace_existing"))
    return item


def create_pipeline_run(
    *,
    vendor: str | None = None,
    actor: dict[str, Any] | None = None,
    replace_existing: bool = False,
) -> dict[str, Any]:
    ensure_vendor_coverage_schema()
    scope = "vendor" if vendor else "all"
    if vendor:
        managed = next(
            (row for row in _vendor_reference()["rows"] if str(row["vendor"]).casefold() == vendor.casefold()),
            None,
        )
        if not managed:
            raise KeyError("Managed vendor not found")
        vendor = str(managed["vendor"])
        if not _approved_vendor_emails().get(vendor.casefold()):
            raise ValueError(
                "Vendor must be approved in both Sheet1 and the Vendor Directory with a valid sender email"
            )
    actor = actor or {}
    with get_db(write=True) as conn:
        conn.execute(
            """
            UPDATE vendor_coverage_pipeline_runs
               SET status='failed',error='Run timed out before completion',completed_at=datetime('now')
             WHERE status IN ('queued','running') AND created_at<datetime('now','-2 hours')
            """
        )
        active = conn.execute(
            "SELECT id FROM vendor_coverage_pipeline_runs WHERE status IN ('queued','running') ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if active:
            raise RuntimeError(f"Vendor Coverage pipeline run #{active['id']} is already in progress")
        cursor = conn.execute(
            """
            INSERT INTO vendor_coverage_pipeline_runs(
                scope,vendor_name,replace_existing,stages_json,triggered_by_id,triggered_by_name
            ) VALUES (?,?,?,?,?,?)
            """,
            (
                scope, vendor, int(replace_existing), json.dumps(_new_pipeline_stages()), actor.get("id"),
                str(actor.get("name") or actor.get("email") or "System"),
            ),
        )
        row = conn.execute("SELECT * FROM vendor_coverage_pipeline_runs WHERE id=?", (cursor.lastrowid,)).fetchone()
    return _pipeline_out(row)


def get_pipeline_run(run_id: int | None = None) -> dict[str, Any] | None:
    ensure_vendor_coverage_schema()
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM vendor_coverage_pipeline_runs WHERE id=?" if run_id else
            "SELECT * FROM vendor_coverage_pipeline_runs ORDER BY id DESC LIMIT 1",
            (run_id,) if run_id else (),
        ).fetchone()
    return _pipeline_out(row) if row else None


def cancel_pipeline_run(run_id: int, actor: dict[str, Any] | None = None) -> dict[str, Any]:
    """Request a cooperative stop; queued work is cancelled immediately."""
    ensure_vendor_coverage_schema()
    actor = actor or {}
    actor_name = str(actor.get("name") or actor.get("email") or "System")
    cancel_queued = False
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT * FROM vendor_coverage_pipeline_runs WHERE id=?", (run_id,),
        ).fetchone()
        if not row:
            raise KeyError("Pipeline run not found")
        if row["cancelled_at"]:
            return _pipeline_out(row)
        if row["status"] not in {"queued", "running"}:
            raise ValueError("Only a queued or running pipeline can be stopped")
        cancel_queued = row["status"] == "queued"
        conn.execute(
            """
            UPDATE vendor_coverage_pipeline_runs
               SET cancel_requested_at=COALESCE(cancel_requested_at,datetime('now')),
                   cancelled_by_id=COALESCE(cancelled_by_id,?),
                   cancelled_by_name=COALESCE(cancelled_by_name,?)
             WHERE id=? AND status IN ('queued','running') AND cancelled_at IS NULL
            """,
            (actor.get("id"), actor_name, run_id),
        )
    if cancel_queued:
        _finish_pipeline_run(run_id, "cancelled")
    stopped = get_pipeline_run(run_id)
    if not stopped:
        raise KeyError("Pipeline run not found")
    return stopped


def _pipeline_cancel_requested(run_id: int) -> bool:
    with get_db() as conn:
        row = conn.execute(
            "SELECT cancel_requested_at,cancelled_at FROM vendor_coverage_pipeline_runs WHERE id=?",
            (run_id,),
        ).fetchone()
    return bool(row and (row["cancel_requested_at"] or row["cancelled_at"]))


def _check_pipeline_cancel(run_id: int) -> None:
    if _pipeline_cancel_requested(run_id):
        raise _PipelineCancelled()


def retry_pipeline_stage(
    run_id: int,
    stage_id: str,
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Requeue one failed stage and every downstream stage on the same run."""
    if stage_id not in PIPELINE_STAGE_IDS:
        raise ValueError("Unknown pipeline stage")
    actor = actor or {}
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT * FROM vendor_coverage_pipeline_runs WHERE id=?", (run_id,),
        ).fetchone()
        if not row:
            raise KeyError("Pipeline run not found")
        active = conn.execute(
            """
            SELECT id FROM vendor_coverage_pipeline_runs
             WHERE id<>? AND status IN ('queued','running')
             ORDER BY id DESC LIMIT 1
            """,
            (run_id,),
        ).fetchone()
        if active:
            raise RuntimeError(f"Vendor Coverage pipeline run #{active['id']} is already in progress")
        stages = json.loads(row["stages_json"] or "[]")
        stage_index = next((index for index, stage in enumerate(stages) if stage.get("id") == stage_id), -1)
        if stage_index < 0:
            raise ValueError("Pipeline stage is not present on this run")
        selected_stage = stages[stage_index]
        retryable_partial = (
            selected_stage.get("status") == "partial"
            and int((selected_stage.get("details") or {}).get("failed") or 0) > 0
        )
        if selected_stage.get("status") not in {"failed", "cancelled"} and not retryable_partial:
            raise ValueError("Only a failed, cancelled, or partially failed pipeline stage can be retried")
        if any(stage.get("status") not in {"success", "partial"} for stage in stages[:stage_index]):
            raise ValueError("Earlier pipeline stages must finish before this stage can be retried")
        if stage_id == "parse" and not (stages[0].get("details") or {}).get("file_ids"):
            raise ValueError("Retry the Freshdesk stage because no attachment is available to parse")
        if stage_id == "shopify" and not (stages[1].get("details") or {}).get("staged_file_ids"):
            raise ValueError("Retry the parse stage because no Viktor JSON is available for Shopify")
        if row["scope"] == "vendor" and stage_id in {"parse", "shopify"}:
            detail_index = 0 if stage_id == "parse" else 1
            detail_key = "file_ids" if stage_id == "parse" else "staged_file_ids"
            file_ids = {int(value) for value in (stages[detail_index].get("details") or {}).get(detail_key) or []}
            placeholders = ",".join("?" for _ in file_ids)
            owned_ids = {
                int(file_row["id"])
                for file_row in conn.execute(
                    f"SELECT id FROM vendor_source_files WHERE id IN ({placeholders}) AND vendor_name=? COLLATE NOCASE",
                    (*file_ids, row["vendor_name"]),
                ).fetchall()
            }
            if owned_ids != file_ids:
                raise ValueError("The saved attachment no longer belongs to this vendor; run this vendor pipeline again")

        default_messages = {stage["id"]: stage["message"] for stage in _new_pipeline_stages()}
        for stage in stages[stage_index:]:
            stage.update(status="pending", message=default_messages.get(stage.get("id"), "Waiting to retry"))
            for key in ("error", "details", "started_at", "completed_at"):
                stage.pop(key, None)
        actor_name = str(
            actor.get("name") or actor.get("email") or row["triggered_by_name"] or "System"
        )
        conn.execute(
            """
            UPDATE vendor_coverage_pipeline_runs
               SET status='queued',current_stage=?,stages_json=?,error=NULL,
                   triggered_by_id=COALESCE(?,triggered_by_id),triggered_by_name=?,
                   started_at=NULL,completed_at=NULL,cancel_requested_at=NULL,cancelled_at=NULL,
                   cancelled_by_id=NULL,cancelled_by_name=NULL
             WHERE id=?
            """,
            (stage_id, json.dumps(stages, default=str), actor.get("id"), actor_name, run_id),
        )
    retried = get_pipeline_run(run_id)
    if not retried:
        raise KeyError("Pipeline run not found")
    return retried


def _recover_interrupted_pipeline_runs() -> int:
    """Fail runs whose in-process worker disappeared during a server restart."""
    with get_db() as conn:
        runs = [dict(row) for row in conn.execute(
            "SELECT id,current_stage FROM vendor_coverage_pipeline_runs WHERE status IN ('queued','running')"
        ).fetchall()]
    reason = "Server restarted before the pipeline completed"
    for run in runs:
        if run.get("current_stage"):
            _update_pipeline_stage(
                int(run["id"]), str(run["current_stage"]), "failed", reason, error=reason,
            )
        _finish_pipeline_run(int(run["id"]), "failed", reason)
    return len(runs)


def _update_pipeline_stage(
    run_id: int,
    stage_id: str,
    status: str,
    message: str,
    *,
    error: str | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT stages_json,cancelled_at FROM vendor_coverage_pipeline_runs WHERE id=?", (run_id,),
        ).fetchone()
        if not row or row["cancelled_at"]:
            return
        stages = json.loads(row["stages_json"] or "[]")
        for stage in stages:
            if stage.get("id") != stage_id:
                continue
            stage.update(status=status, message=message)
            if status == "running" and not stage.get("started_at"):
                stage["started_at"] = _now()
            if status in {"success", "partial", "failed", "cancelled", "skipped"}:
                stage["completed_at"] = _now()
            if error:
                stage["error"] = error[:2000]
            if details is not None:
                stage["details"] = details
            break
        conn.execute(
            """
            UPDATE vendor_coverage_pipeline_runs
               SET status=CASE WHEN ?='running' THEN 'running' ELSE status END,
                   current_stage=?,stages_json=?,started_at=COALESCE(started_at,datetime('now'))
             WHERE id=?
            """,
            (status, stage_id, json.dumps(stages, default=str), run_id),
        )


def _finish_pipeline_run(run_id: int, status: str, error: str | None = None) -> None:
    with get_db(write=True) as conn:
        row = conn.execute(
            """
            SELECT status,current_stage,stages_json,cancel_requested_at,cancelled_at
              FROM vendor_coverage_pipeline_runs WHERE id=?
            """,
            (run_id,),
        ).fetchone()
        if not row:
            return
        if row["cancelled_at"] and status != "cancelled":
            return
        stages = json.loads(row["stages_json"] or "[]")
        if status != "cancelled" and row["cancel_requested_at"] and any(
            stage.get("status") in {"pending", "running"} for stage in stages
        ):
            status, error = "cancelled", None
        if status == "cancelled":
            current_stage = str(row["current_stage"] or "")
            current_index = next(
                (index for index, stage in enumerate(stages) if stage.get("id") == current_stage),
                next((index for index, stage in enumerate(stages) if stage.get("status") == "running"), -1),
            )
            if current_index < 0:
                current_index = next(
                    (index for index, stage in enumerate(stages) if stage.get("status") == "pending"), -1,
                )
            for index, stage in enumerate(stages):
                if index == current_index and stage.get("status") in {"pending", "running"}:
                    stage.update(
                        status="cancelled", message="Stopped safely by user", completed_at=_now(),
                    )
                elif index > current_index and stage.get("status") == "pending":
                    stage.update(
                        status="skipped", message="Skipped because the pipeline was stopped", completed_at=_now(),
                    )
        else:
            for stage in stages:
                if stage.get("status") == "pending":
                    stage.update(status="skipped", message="Skipped because an earlier stage failed", completed_at=_now())
        stored_status = "failed" if status == "cancelled" else status
        cancelled = status == "cancelled"
        conn.execute(
            """
            UPDATE vendor_coverage_pipeline_runs
               SET status=?,current_stage=NULL,stages_json=?,error=?,completed_at=datetime('now'),
                   cancel_requested_at=CASE WHEN ? THEN COALESCE(cancel_requested_at,datetime('now')) ELSE NULL END,
                   cancelled_at=CASE WHEN ? THEN COALESCE(cancelled_at,datetime('now')) ELSE NULL END,
                   cancelled_by_id=CASE WHEN ? THEN cancelled_by_id ELSE NULL END,
                   cancelled_by_name=CASE WHEN ? THEN cancelled_by_name ELSE NULL END
             WHERE id=?
            """,
            (
                stored_status, json.dumps(stages, default=str), error[:2000] if error else None,
                cancelled, cancelled, cancelled, cancelled, run_id,
            ),
        )


def run_pipeline(run_id: int) -> dict[str, Any] | None:
    run = get_pipeline_run(run_id)
    if run and run["status"] == "cancelling":
        _finish_pipeline_run(run_id, "cancelled")
        return get_pipeline_run(run_id)
    if not run or run["status"] not in {"queued", "running"}:
        return run
    vendor = run.get("vendor_name")
    actor = {"id": run.get("triggered_by_id"), "name": run.get("triggered_by_name")}
    start_stage = run.get("current_stage") if run.get("current_stage") in PIPELINE_STAGE_IDS else "freshdesk"
    start_index = PIPELINE_STAGE_IDS.index(str(start_stage))
    stage_statuses = [
        str(stage.get("status")) for stage in run.get("stages", [])[:start_index]
        if stage.get("status") in {"success", "partial"}
    ]
    prior_details = {
        str(stage.get("id")): stage.get("details") or {}
        for stage in run.get("stages", [])
    }
    current_stage = str(start_stage)

    def check_cancel() -> None:
        _check_pipeline_cancel(run_id)

    try:
        with background_sync_context():
            check_cancel()
            freshdesk = dict(prior_details.get("freshdesk") or {})
            file_ids = [int(value) for value in freshdesk.get("file_ids") or []]
            if start_index == 0:
                _update_pipeline_stage(run_id, "freshdesk", "running", "Viktor is finding the latest usable Freshdesk source")
                tracker: dict[str, Any] | None = None
                tracker_error = None
                try:
                    tracker = sync_vendor_reference()
                    _vendor_email_directory(force_refresh=True)
                except Exception as exc:
                    tracker_error = str(exc)
                check_cancel()

                def report_freshdesk_progress(state: dict[str, Any]) -> None:
                    _update_pipeline_stage(
                        run_id, "freshdesk", "running",
                        f"Checked {state.get('vendors_checked', 0)}/{state.get('vendors_total', 0)} vendors; "
                        f"found {len(state.get('file_ids') or [])} source(s)",
                        details=state,
                    )

                freshdesk = sync_freshdesk_attachments(
                    vendor=vendor,
                    parse_files=False,
                    progress=report_freshdesk_progress,
                    cancel_check=check_cancel,
                )
                check_cancel()
                if not freshdesk.get("configured"):
                    reason = str(freshdesk.get("reason") or "Freshdesk is not configured").replace("_", " ")
                    _update_pipeline_stage(run_id, "freshdesk", "failed", reason, error=reason, details=freshdesk)
                    _finish_pipeline_run(run_id, "failed", reason)
                    return get_pipeline_run(run_id)
                file_ids = [int(value) for value in freshdesk.get("file_ids") or []]
                if vendor and not freshdesk.get("vendors_checked"):
                    reason = str(freshdesk.get("failure_reason") or "No verified sender email is configured for this vendor")
                    _update_pipeline_stage(run_id, "freshdesk", "failed", reason, error=reason, details=freshdesk)
                    _finish_pipeline_run(run_id, "failed", reason)
                    return get_pipeline_run(run_id)
                if vendor and not file_ids:
                    reason = (freshdesk.get("errors") or ["No usable attachment or verified public conversation was found"])[0]
                    _update_pipeline_stage(run_id, "freshdesk", "failed", reason, error=reason, details=freshdesk)
                    _finish_pipeline_run(run_id, "failed", reason)
                    return get_pipeline_run(run_id)
                freshdesk_partial = bool(
                    tracker_error or freshdesk.get("failed") or freshdesk.get("not_found") or freshdesk.get("needs_mapping")
                )
                first_status = "partial" if freshdesk_partial else "success"
                stage_statuses.append(first_status)
                freshdesk = {**freshdesk, "vendor_tracker": tracker, "vendor_tracker_error": tracker_error}
                _update_pipeline_stage(
                    run_id, "freshdesk", first_status,
                    f"Found {len(file_ids)} source(s); downloaded {freshdesk.get('downloaded', 0)}, reused {freshdesk.get('duplicates', 0)}",
                    error=tracker_error or ((freshdesk.get("errors") or [None])[0]), details=freshdesk,
                )

            processed = dict(prior_details.get("parse") or {})
            staged_ids = [int(value) for value in processed.get("staged_file_ids") or []]
            reviewed_ids = [int(value) for value in processed.get("reviewed_file_ids") or []]
            if start_index <= 1:
                current_stage = "parse"
                check_cancel()
                _update_pipeline_stage(run_id, "parse", "running", "Viktor is mapping the Freshdesk source into staged JSON")

                def report_parse_progress(state: dict[str, Any]) -> None:
                    _update_pipeline_stage(
                        run_id, "parse", "running",
                        f"Processed {state.get('checked', 0)}/{state.get('files_total', 0)} source(s)",
                        details=state,
                    )

                processed = _process_source_files(
                    file_ids, progress=report_parse_progress, cancel_check=check_cancel,
                )
                check_cancel()
                processed_ids = [int(value) for value in processed["successful_file_ids"]]
                staged_ids = processed_ids
                reviewed_ids = [int(value) for value in processed.get("reviewed_file_ids") or []]
                processed["staged_file_ids"] = staged_ids
                if not staged_ids and not reviewed_ids:
                    reason = (processed["errors"] or ["No Freshdesk source data was available to parse"])[0]
                    _update_pipeline_stage(run_id, "parse", "failed", reason, error=reason, details=processed)
                    _finish_pipeline_run(run_id, "failed", reason)
                    return get_pipeline_run(run_id)
                parse_status = "partial" if processed["failed"] or reviewed_ids else "success"
                stage_statuses.append(parse_status)
                _update_pipeline_stage(
                    run_id, "parse", parse_status,
                    f"Staged {len(staged_ids)} actionable JSON file(s); review-only {len(reviewed_ids)}, reused {processed['reused']}",
                    error=(processed["errors"] or [None])[0], details=processed,
                )

            if not staged_ids and reviewed_ids:
                reason = "The Freshdesk source was saved for staff review and was not sent to Shopify"
                _update_pipeline_stage(
                    run_id, "shopify", "skipped", reason,
                    details={"checked": 0, "reviewed_file_ids": reviewed_ids, "reason": reason},
                )
                _finish_pipeline_run(run_id, "partial")
                return get_pipeline_run(run_id)

            current_stage = "shopify"
            check_cancel()
            _update_pipeline_stage(run_id, "shopify", "running", "Verifying staged JSON with Shopify, then committing database records")
            baseline: dict[str, Any] = {
                "checked": 0,
                "committed": 0,
                "changes": 0,
                "verified": 0,
                "mismatch": 0,
                "missing": 0,
                "ambiguous": 0,
                "stale": 0,
                "blocked": 0,
                "failed": 0,
                "pending_batches": 0,
                "committed_file_ids": [],
                "errors": [],
            }
            for file_id in staged_ids:
                baseline["checked"] += 1
                with get_db() as conn:
                    source_row = conn.execute(
                        "SELECT vendor_name FROM vendor_source_files WHERE id=?", (file_id,),
                    ).fetchone()
                baseline["current_vendor"] = str(source_row["vendor_name"] or "") if source_row else ""
                baseline["current_file_id"] = file_id
                _update_pipeline_stage(
                    run_id, "shopify", "running",
                    f"Verifying {baseline['current_vendor'] or 'the current vendor'} with Shopify",
                    details=dict(baseline),
                )
                comparison_keys = ("verified", "mismatch", "missing", "ambiguous", "stale", "blocked")
                previous_counts = {key: int(baseline.get(key) or 0) for key in comparison_keys}
                try:
                    def report_progress(comparison: dict[str, Any]) -> None:
                        for key in (
                            "records_checked", "records_total", "chunks_completed", "chunks_total", "chunk_size",
                        ):
                            baseline[key] = int(comparison.get(key) or 0)
                        for key in comparison_keys:
                            baseline[key] = previous_counts[key] + int(comparison.get(key) or 0)
                        baseline["current_file_id"] = file_id
                        _update_pipeline_stage(
                            run_id,
                            "shopify",
                            "running",
                            f"Verified {baseline['records_checked']}/{baseline['records_total']} records "
                            f"in {baseline['chunks_completed']}/{baseline['chunks_total']} chunks",
                            details=dict(baseline),
                        )

                    verified = _verify_staged_file(
                        file_id, progress=report_progress, cancel_check=check_cancel,
                    )
                    check_cancel()
                    committed = _commit_verified_file(file_id, actor)
                    comparison = verified.get("verification") or {}
                    baseline["committed"] += 1
                    baseline["changes"] += int(committed.get("changes") or 0)
                    for key in comparison_keys:
                        baseline[key] = previous_counts[key] + int(comparison.get(key) or 0)
                    baseline["committed_file_ids"].append(file_id)
                    _update_pipeline_stage(
                        run_id, "shopify", "running",
                        f"Committed {baseline['committed']}/{len(staged_ids)} verified file(s)",
                        details=dict(baseline),
                    )
                    check_cancel()
                except _PipelineCancelled:
                    raise
                except Exception as exc:
                    baseline["failed"] += 1
                    baseline["errors"].append(f"Source file {file_id}: {exc}")
            if not baseline["committed"]:
                reason = (baseline["errors"] or ["No staged JSON passed Shopify verification"])[0]
                _update_pipeline_stage(run_id, "shopify", "failed", reason, error=reason, details=baseline)
                _finish_pipeline_run(run_id, "failed", reason)
                return get_pipeline_run(run_id)
            shopify_status = "partial" if baseline["failed"] else "success"
            stage_statuses.append(shopify_status)
            _update_pipeline_stage(
                run_id, "shopify", shopify_status,
                f"Verified {baseline['checked']} JSON file(s); committed {baseline['committed']} file(s) and {baseline['changes']} change(s)",
                error=(baseline.get("errors") or [None])[0], details=baseline,
            )
            final_status = "partial" if "partial" in stage_statuses else "success"
            _finish_pipeline_run(run_id, final_status)
    except _PipelineCancelled:
        _finish_pipeline_run(run_id, "cancelled")
    except Exception as exc:
        reason = str(exc)
        _update_pipeline_stage(run_id, current_stage, "failed", reason, error=reason)
        _finish_pipeline_run(run_id, "failed", reason)
    return get_pipeline_run(run_id)


def sync_vendor_coverage(*, include_freshdesk: bool = True) -> dict[str, Any]:
    """Compatibility entry point that runs the same staged Viktor pipeline as the UI."""
    ensure_vendor_coverage_schema()
    try:
        tracker = sync_vendor_reference()
    except Exception as exc:
        tracker = {"status": "error", "error": str(exc)}
    pipeline = None
    if include_freshdesk:
        run = create_pipeline_run(actor={"name": "Vendor Coverage sync"}, replace_existing=True)
        pipeline = run_pipeline(int(run["id"]))
    return {
        "vendor_tracker": tracker,
        "pipeline": pipeline,
        "completed_at": _now(),
    }


def _source_health(conn: sqlite3.Connection) -> dict[str, Any]:
    try:
        listing = dict(conn.execute("SELECT * FROM viktor_listing_queue_sync_state WHERE id=1").fetchone() or {})
    except sqlite3.Error:
        listing = {}
    inboxes = tuple(settings.VENDOR_COVERAGE_INBOXES)
    freshdesk = conn.execute(
        "SELECT MAX(created_at) AS latest FROM vendor_coverage_events WHERE event_type='source_lookup'"
    ).fetchone()
    scan_health = conn.execute(
        """
        SELECT COUNT(*) AS scanned,
               SUM(CASE WHEN scan.error IS NOT NULL THEN 1 ELSE 0 END) AS failed,
               MAX(scan.scanned_at) AS latest
        FROM vendor_coverage_ticket_scans scan
        """
    ).fetchone()
    parser = conn.execute(
        f"""
        SELECT COUNT(*) AS total,
               SUM(CASE WHEN f.parse_status='error' AND NOT EXISTS (
                   SELECT 1 FROM vendor_source_files newer
                   WHERE newer.ticket_id=f.ticket_id AND newer.attachment_id=f.attachment_id
                     AND newer.id>f.id AND newer.parse_status<>'error'
               ) THEN 1 ELSE 0 END) AS failed
        FROM vendor_source_files f
        WHERE {_current_source_sql('f')}
        """
    ).fetchone()
    email_directory = dict(_VENDOR_EMAIL_DIRECTORY_STATUS)
    email_directory_ready = email_directory.get("status") == "connected"
    return {
        "vendor_tracker": dict(_VENDOR_REFERENCE_STATUS),
        "listing_queue": {
            "status": listing.get("status", "not_configured") if settings.VICTOR_LISTING_QUEUE else "not_configured",
            "last_synced_at": listing.get("last_completed_at"),
            "error": listing.get("last_error"),
            "role": "downstream_execution",
        },
        "freshdesk": {
            "status": (
                "not_configured" if not settings.VIKTOR_API_KEY or not inboxes
                else "issues" if not email_directory_ready or (scan_health and int(scan_health["failed"] or 0))
                else "connected"
            ),
            "last_synced_at": freshdesk["latest"] if freshdesk else None,
            "inboxes": list(inboxes),
            "scanned_tickets": int(scan_health["scanned"] or 0) if scan_health else 0,
            "failed": int(scan_health["failed"] or 0) if scan_health else 0,
            "last_attachment_scan_at": scan_health["latest"] if scan_health else None,
            "error": (
                f"Freshdesk attachment intake has {int(scan_health['failed'] or 0)} failed ticket scan(s)"
                if scan_health and int(scan_health["failed"] or 0) else None
            ),
            "reason": (
                "viktor_not_configured" if not settings.VIKTOR_API_KEY
                else "vendor_coverage_inboxes_not_configured" if not inboxes
                else "vendor_email_sheet_unavailable" if not email_directory_ready
                else None
            ),
        },
        "vendor_email_directory": email_directory,
        "shopify": {
            "status": "connected" if settings.VIKTOR_API_KEY else "not_configured",
            "stores": 1 if settings.VIKTOR_API_KEY else 0,
        },
        "parser": {
            "status": "issues" if parser and int(parser["failed"] or 0) else "healthy",
            "files": int(parser["total"] or 0) if parser else 0,
            "failed": int(parser["failed"] or 0) if parser else 0,
        },
    }


def _freshness(last_received: str | None, expected_days: int | None) -> str:
    if not expected_days:
        return "unknown"
    if not last_received:
        return "overdue"
    try:
        received = datetime.fromisoformat(str(last_received).replace("Z", "+00:00"))
        if received.tzinfo is None:
            received = received.replace(tzinfo=timezone.utc)
    except ValueError:
        return "unknown"
    return "current" if datetime.now(timezone.utc) - received <= timedelta(days=expected_days) else "overdue"


def get_overview() -> dict[str, Any]:
    ensure_vendor_coverage_schema()
    try:
        reference_rows = _vendor_reference()["rows"]
        approved_emails = _approved_vendor_emails()
    except RuntimeError:
        reference_rows = []
        approved_emails = {}
    references = {
        str(row["vendor"]).casefold(): row
        for row in reference_rows
        if approved_emails.get(str(row["vendor"]).casefold())
    }
    vendor_names = [str(row["vendor"]) for row in reference_rows if str(row["vendor"]).casefold() in references]
    with get_db() as conn:
        vendor_rows = conn.execute(
            f"""
            WITH names(vendor) AS (VALUES {','.join('(?)' for _ in vendor_names)}), files AS (
                SELECT vendor_name AS vendor,COUNT(*) AS files,
                       SUM(CASE WHEN parse_status='error' THEN 1 ELSE 0 END) AS file_errors,
                       SUM(CASE WHEN parse_status IN ('parsed','stored_review') THEN 1 ELSE 0 END) AS usable_files,
                       MAX(received_at) AS last_received
                  FROM vendor_source_files
                 WHERE {_visible_source_sql('vendor_source_files')}
                 GROUP BY vendor_name
            ), latest_files AS (
                SELECT id,vendor_name AS vendor,ticket_id,original_name,
                       ROW_NUMBER() OVER (
                           PARTITION BY LOWER(vendor_name)
                           ORDER BY COALESCE(received_at,created_at) DESC,id DESC
                       ) AS row_number
                  FROM vendor_source_files
                 WHERE {_visible_source_sql('vendor_source_files')}
            ), work AS (
                SELECT b.vendor_name AS vendor,
                       COUNT(DISTINCT b.id) AS total_batches,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 THEN b.id END) AS batches,
                       COUNT(DISTINCT CASE WHEN b.excluded=1 OR b.status='verified_live' OR b.verification_status='verified_live' THEN b.id END) AS resolved_batches,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND b.status NOT IN ('verified_live','excluded') THEN b.id END) AS open_batches,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' THEN c.id END) AS changes,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.verification_status<>'verified' THEN c.id END) AS open_changes,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.baseline_status<>'not_checked' THEN c.id END) AS baseline_checked,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.baseline_status IN ('verified','match') THEN c.id END) AS baseline_matches,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND (
                           c.baseline_status='ambiguous' OR (
                               c.baseline_status='mismatch' AND LOWER(COALESCE(c.baseline_error,'')) NOT LIKE '%not found%'
                           )
                       ) THEN c.id END) AS baseline_mismatches,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND (
                           c.baseline_status='missing' OR (
                               c.baseline_status='mismatch' AND LOWER(COALESCE(c.baseline_error,'')) LIKE '%not found%'
                           )
                       ) THEN c.id END) AS baseline_missing,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.baseline_status='stale' THEN c.id END) AS baseline_errors,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND (
                           c.issue_code IS NOT NULL OR c.change_type='unknown'
                       ) THEN c.id END) AS baseline_blocked,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.baseline_status='not_checked' THEN c.id END) AS baseline_pending,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.verification_status='verified' THEN c.id END) AS verified,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.issue_code IS NOT NULL AND c.approval_status<>'excluded' THEN c.id END) AS issues,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.verification_status<>'verified' THEN NULLIF(TRIM(c.style),'') END) AS open_styles,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.verification_status<>'verified' THEN NULLIF(TRIM(c.color),'') END) AS open_colors,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.change_type='new_style' THEN NULLIF(c.style,'') END) AS new_styles,
                       COUNT(DISTINCT CASE WHEN b.excluded=0 AND c.approval_status<>'excluded' AND c.change_type='new_color' THEN NULLIF(c.color,'') END) AS new_colors
                  FROM vendor_work_batches b
                  JOIN vendor_source_files source ON source.id=b.source_file_id
                  LEFT JOIN vendor_expected_changes c ON c.batch_id=b.id
                 WHERE {_current_source_sql('source')}
                 GROUP BY b.vendor_name
            ), verified AS (
                SELECT b.vendor_name AS vendor,MAX(v.checked_at) AS latest_verified_at
                  FROM vendor_verifications v
                  JOIN vendor_work_batches b ON b.id=v.batch_id
                  JOIN vendor_source_files source ON source.id=b.source_file_id
                 WHERE v.phase='final' AND {_current_source_sql('source')}
                 GROUP BY b.vendor_name
            ), latest_lookup AS (
                SELECT vendor_name AS vendor,message,metadata_json,
                       ROW_NUMBER() OVER (
                           PARTITION BY LOWER(vendor_name)
                           ORDER BY created_at DESC,id DESC
                       ) AS row_number
                  FROM vendor_coverage_events
                 WHERE event_type='source_lookup'
            )
            SELECT n.vendor,
                   COALESCE(f.files,0) AS files,COALESCE(f.file_errors,0) AS file_errors,
                   COALESCE(f.usable_files,0) AS usable_files,
                   COALESCE(w.batches,0) AS batches,
                   COALESCE(w.total_batches,0) AS total_batches,COALESCE(w.resolved_batches,0) AS resolved_batches,
                   COALESCE(w.open_batches,0) AS open_batches,COALESCE(w.changes,0) AS changes,
                   COALESCE(w.open_changes,0) AS open_changes,
                   COALESCE(w.baseline_checked,0) AS baseline_checked,
                   COALESCE(w.baseline_matches,0) AS baseline_matches,
                   COALESCE(w.baseline_mismatches,0) AS baseline_mismatches,
                   COALESCE(w.baseline_missing,0) AS baseline_missing,
                   COALESCE(w.baseline_errors,0) AS baseline_errors,
                   COALESCE(w.baseline_blocked,0) AS baseline_blocked,
                   COALESCE(w.baseline_pending,0) AS baseline_pending,
                   COALESCE(w.verified,0) AS verified,COALESCE(w.issues,0) AS issues,
                   COALESCE(w.open_styles,0) AS open_styles,COALESCE(w.open_colors,0) AS open_colors,
                   COALESCE(w.new_styles,0) AS new_styles,COALESCE(w.new_colors,0) AS new_colors,
                   f.last_received,latest.id AS latest_file_id,latest.ticket_id AS latest_ticket_id,
                   latest.original_name AS latest_file,
                   v.latest_verified_at,
                   lookup.message AS latest_lookup_status,
                   lookup.metadata_json AS latest_lookup_metadata_json,
                   (SELECT owner_name FROM vendor_work_batches owner
                     WHERE LOWER(owner.vendor_name)=LOWER(n.vendor) AND owner.excluded=0
                       AND owner.status NOT IN ('verified_live','excluded') AND owner.owner_name IS NOT NULL
                       AND EXISTS (
                           SELECT 1 FROM vendor_source_files owner_source
                            WHERE owner_source.id=owner.source_file_id
                              AND {_current_source_sql('owner_source')}
                       )
                     ORDER BY owner.updated_at DESC,owner.id DESC LIMIT 1) AS owner_name,
                   NULL AS active_products,NULL AS available_inventory,NULL AS last_new_listing_added,
                   NULL AS days_since_new_listing,NULL AS last_inventory_update,NULL AS days_since_last_inventory_update,
                   NULL AS inventory_change,NULL AS last_listing_updated,NULL AS days_since_last_listing_update,
                   NULL AS tracker_notes,
                   s.expected_frequency_days,s.inventory_mode,s.shopify_store,s.inventory_location_id,
                   0 AS has_sender_email
            FROM names n
            LEFT JOIN vendor_settings s ON LOWER(s.canonical_name)=LOWER(n.vendor)
            LEFT JOIN files f ON LOWER(f.vendor)=LOWER(n.vendor)
            LEFT JOIN latest_files latest ON LOWER(latest.vendor)=LOWER(n.vendor) AND latest.row_number=1
            LEFT JOIN work w ON LOWER(w.vendor)=LOWER(n.vendor)
            LEFT JOIN verified v ON LOWER(v.vendor)=LOWER(n.vendor)
            LEFT JOIN latest_lookup lookup ON LOWER(lookup.vendor)=LOWER(n.vendor) AND lookup.row_number=1
            WHERE TRIM(COALESCE(n.vendor,''))<>''
            ORDER BY issues DESC,open_batches DESC,n.vendor COLLATE NOCASE
            """,
            tuple(vendor_names),
        ).fetchall() if vendor_names else []
        vendors = []
        for row in vendor_rows:
            item = dict(row)
            if not approved_emails.get(str(item["vendor"]).casefold()):
                continue
            reference = references[str(item["vendor"]).casefold()]
            try:
                lookup_metadata = json.loads(item.pop("latest_lookup_metadata_json", "") or "{}")
            except json.JSONDecodeError:
                lookup_metadata = {}
            lookup_status = item.pop("latest_lookup_status", None)
            item["latest_failure"] = (
                str(lookup_metadata.get("reason") or lookup_metadata.get("error") or "Freshdesk lookup failed.")
                if lookup_status in {"not_found", "viktor_failed"}
                else None
            )
            for field in (
                "active_products", "available_inventory", "last_new_listing_added", "days_since_new_listing",
                "last_inventory_update", "days_since_last_inventory_update", "inventory_change",
                "last_listing_updated", "days_since_last_listing_update", "tracker_notes",
            ):
                item[field] = reference.get(field)
            item["has_sender_email"] = True
            item["latest_download_url"] = (
                f"/api/viktor/vendor-coverage/files/{item['latest_file_id']}/download"
                if item.get("latest_file_id") else None
            )
            item["latest_ticket_url"] = _freshdesk_ticket_url(item.get("latest_ticket_id"))
            item["comparison_status"] = _comparison_status({**item, "comparison_total": item["changes"]})
            received_complete = bool(
                not item["file_errors"]
                and item["usable_files"]
                and item["total_batches"]
                and item["resolved_batches"] == item["total_batches"]
            )
            if item["file_errors"] or item["issues"]:
                status = "needs_review"
            elif item["open_batches"]:
                status = "open"
            elif item["batches"] and item["changes"] and item["verified"] == item["changes"]:
                status = "verified_live"
            elif received_complete:
                status = "received_complete"
            elif item["files"]:
                status = "received"
            else:
                status = "unknown"
            if item["file_errors"]:
                next_action = "Review current file parse error"
            elif item["issues"]:
                next_action = "Review file or mapping issues"
            elif item["baseline_errors"]:
                next_action = "Retry Shopify comparison errors"
            elif item["baseline_missing"]:
                next_action = f"Review {item['baseline_missing']} missing Shopify item(s)"
            elif item["baseline_mismatches"]:
                next_action = f"Review {item['baseline_mismatches']} Shopify gap(s)"
            elif item["comparison_status"] == "incomplete":
                next_action = "Complete the Shopify comparison"
            elif item["comparison_status"] == "no_gaps":
                next_action = "No Shopify gaps found"
            elif item["open_batches"]:
                next_action = "Complete and verify open work"
            elif item["files"] and not item["latest_verified_at"]:
                next_action = "Review received file"
            elif item["latest_verified_at"]:
                next_action = "No open received work"
            else:
                next_action = "No received file"
            item.update(
                status=status,
                freshness=_freshness(item.get("last_received"), item.get("expected_frequency_days")),
                received_work_complete=received_complete,
                next_action=next_action,
                confirmed_missing_files=0,
                requested_files=0,
                matched_files=item["files"],
                awaiting_files=0,
                ambiguous_files=0,
                request_issues=0,
            )
            vendors.append(item)
        summary = {
            "vendors": len(vendors),
            "open": sum(1 for item in vendors if item["open_batches"]),
            "needs_review": sum(1 for item in vendors if item["status"] == "needs_review"),
            "verified_live": sum(1 for item in vendors if item["status"] == "verified_live"),
            "received_work_complete": sum(1 for item in vendors if item["received_work_complete"]),
            "confirmed_missing_files": 0,
            "schedule_unknown": sum(1 for item in vendors if item["freshness"] == "unknown"),
            "requested_files": 0,
            "awaiting_files": 0,
            "files": sum(int(item["files"] or 0) for item in vendors),
            "batches": sum(int(item["batches"] or 0) for item in vendors),
            "baseline_checked": sum(int(item["baseline_checked"] or 0) for item in vendors),
            "baseline_matches": sum(int(item["baseline_matches"] or 0) for item in vendors),
            "baseline_mismatches": sum(int(item["baseline_mismatches"] or 0) for item in vendors),
            "baseline_missing": sum(int(item["baseline_missing"] or 0) for item in vendors),
            "baseline_errors": sum(int(item["baseline_errors"] or 0) for item in vendors),
            "baseline_blocked": sum(int(item["baseline_blocked"] or 0) for item in vendors),
            "baseline_pending": sum(int(item["baseline_pending"] or 0) for item in vendors),
            "comparison_total": sum(int(item["changes"] or 0) for item in vendors),
            "comparison_clean": sum(1 for item in vendors if item["comparison_status"] == "no_gaps"),
            "returns": int(conn.execute("SELECT COUNT(*) FROM vendor_return_items").fetchone()[0]),
        }
        return_sources = [
            _file_out(row)
            for row in conn.execute(
                f"""
                SELECT source.* FROM vendor_source_files source
                 WHERE {_current_source_sql('source')} AND source.classification='return_review'
                 ORDER BY COALESCE(source.received_at,source.created_at) DESC,source.id DESC
                """
            ).fetchall()
        ]
        return {
            "summary": summary,
            "vendors": vendors,
            "return_sources": return_sources,
            "sources": _source_health(conn),
            "generated_at": _now(),
        }


def _conversation_out(stored_path: str) -> dict[str, Any] | None:
    root = (Path(settings.UPLOADS_DIR) / "vendor-coverage").resolve()
    target = (Path(settings.UPLOADS_DIR) / stored_path).resolve()
    try:
        if not target.is_relative_to(root) or not target.is_file() or target.stat().st_size > 2_000_000:
            return None
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict) or payload.get("source_kind") != "freshdesk_conversation":
        return None
    raw_messages = payload.get("messages")
    if not isinstance(raw_messages, list):
        return None
    messages = []
    for raw in raw_messages[:100]:
        if not isinstance(raw, dict):
            continue
        body = str(raw.get("body_text") or "").strip()
        if not body:
            continue
        messages.append({
            "id": str(raw.get("id") or "")[:200],
            "direction": "outgoing" if raw.get("direction") == "outgoing" else "incoming",
            "trusted_sender": bool(raw.get("trusted_sender")),
            "sender": str(raw.get("sender") or "")[:320],
            "created_at": raw.get("created_at"),
            "body_text": body,
        })
    return {"subject": str(payload.get("subject") or "")[:500], "messages": messages} if messages else None


def _file_out(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    stored = str(item.get("stored_path") or "")
    item["download_url"] = f"/api/viktor/vendor-coverage/files/{item['id']}/download" if stored else None
    try:
        item["parser_metadata"] = json.loads(item.pop("parser_metadata_json", "") or "{}")
    except (TypeError, json.JSONDecodeError):
        item["parser_metadata"] = {}
    if item["parser_metadata"].get("source_kind") == "conversation" and stored:
        item["conversation"] = _conversation_out(stored)
    for private_field in ("remote_url", "stored_path", "sha256", "source_key"):
        item.pop(private_field, None)
    return item


def source_file_download(file_id: int) -> tuple[Path, str]:
    with get_db() as conn:
        row = conn.execute(
            f"""
            SELECT source.stored_path,source.original_name
              FROM vendor_source_files source
             WHERE source.id=? AND {_visible_source_sql('source')}
            """,
            (file_id,),
        ).fetchone()
    if not row or not row["stored_path"]:
        raise KeyError("Source file not found")
    root = (Path(settings.UPLOADS_DIR) / "vendor-coverage").resolve()
    target = (Path(settings.UPLOADS_DIR) / str(row["stored_path"])).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise KeyError("Stored source file not found")
    return target, _safe_filename(str(row["original_name"]))


def _batch_rows(
    conn: sqlite3.Connection,
    vendor: str,
    *,
    batch_id: int | None = None,
    change_limit: int | None = BATCH_CHANGE_PREVIEW_LIMIT,
) -> list[dict[str, Any]]:
    result = []
    batch_filter = "AND batch.id=?" if batch_id is not None else ""
    params: tuple[Any, ...] = (vendor, batch_id) if batch_id is not None else (vendor,)
    batches = conn.execute(
        f"""
        SELECT batch.* FROM vendor_work_batches batch
        JOIN vendor_source_files source ON source.id=batch.source_file_id
        WHERE LOWER(batch.vendor_name)=LOWER(?) AND batch.excluded=0
          AND {_current_source_sql('source')} {batch_filter}
        ORDER BY batch.updated_at DESC,batch.id DESC
        """,
        params,
    ).fetchall()
    for batch in batches:
        item = dict(batch)
        item["excluded"] = bool(item["excluded"])
        item["received_complete"] = bool(item["received_complete"])
        counts = dict(conn.execute(
            """
            SELECT COUNT(*) AS changes,
                   SUM(CASE WHEN approval_status<>'excluded' THEN 1 ELSE 0 END) AS comparison_total,
                   SUM(CASE WHEN approval_status<>'excluded' AND baseline_status<>'not_checked' THEN 1 ELSE 0 END) AS baseline_checked,
                   SUM(CASE WHEN approval_status<>'excluded' AND baseline_status IN ('verified','match') THEN 1 ELSE 0 END) AS baseline_matches,
                   SUM(CASE WHEN approval_status<>'excluded' AND (
                       baseline_status='ambiguous' OR (
                           baseline_status='mismatch' AND LOWER(COALESCE(baseline_error,'')) NOT LIKE '%not found%'
                       )
                   ) THEN 1 ELSE 0 END) AS baseline_mismatches,
                   SUM(CASE WHEN approval_status<>'excluded' AND (
                       baseline_status='missing' OR (
                           baseline_status='mismatch' AND LOWER(COALESCE(baseline_error,'')) LIKE '%not found%'
                       )
                   ) THEN 1 ELSE 0 END) AS baseline_missing,
                   SUM(CASE WHEN approval_status<>'excluded' AND baseline_status='stale' THEN 1 ELSE 0 END) AS baseline_errors,
                   SUM(CASE WHEN approval_status<>'excluded' AND (issue_code IS NOT NULL OR change_type='unknown') THEN 1 ELSE 0 END) AS baseline_blocked,
                   SUM(CASE WHEN approval_status<>'excluded' AND baseline_status='not_checked' THEN 1 ELSE 0 END) AS baseline_pending,
                   SUM(CASE WHEN verification_status='verified' THEN 1 ELSE 0 END) AS verified,
                   SUM(CASE WHEN issue_code IS NOT NULL AND approval_status<>'excluded' THEN 1 ELSE 0 END) AS issues,
                   SUM(CASE WHEN execution_status='completed' THEN 1 ELSE 0 END) AS executed
              FROM vendor_expected_changes WHERE batch_id=?
            """,
            (batch["id"],),
        ).fetchone())
        count_values = {key: int(value or 0) for key, value in counts.items()}
        limit_sql = " LIMIT ?" if change_limit is not None else ""
        change_params: tuple[Any, ...] = (
            (batch["id"], max(0, int(change_limit))) if change_limit is not None else (batch["id"],)
        )
        changes = [dict(row) for row in conn.execute(
            """
            SELECT c.*,
                   (SELECT checked_at FROM vendor_verifications v WHERE v.expected_change_id=c.id AND v.phase='final' ORDER BY v.id DESC LIMIT 1) AS last_checked_at,
                   (SELECT error FROM vendor_verifications v WHERE v.expected_change_id=c.id AND v.phase='final' ORDER BY v.id DESC LIMIT 1) AS verification_error
            FROM vendor_expected_changes c WHERE c.batch_id=? ORDER BY c.source_row,c.id
            """ + limit_sql,
            change_params,
        )]
        item["changes"] = changes
        item["counts"] = count_values
        item["comparison_status"] = _comparison_status(count_values)
        item["changes_returned"] = len(changes)
        item["changes_truncated"] = len(changes) < count_values["changes"]
        item["change_preview_limit"] = change_limit
        result.append(item)
    return result


def get_vendor_detail(vendor: str) -> dict[str, Any]:
    ensure_vendor_coverage_schema()
    reference = next(
        (row for row in _vendor_reference()["rows"] if str(row["vendor"]).casefold() == vendor.casefold()),
        None,
    )
    email_directory = _vendor_email_directory()
    if not reference or not email_directory["emails"].get(str(reference["vendor"]).casefold()):
        raise KeyError("Vendor is not approved in both Google Sheets")
    vendor = str(reference["vendor"])
    with get_db() as conn:
        setting_row = conn.execute("SELECT * FROM vendor_settings WHERE LOWER(canonical_name)=LOWER(?)", (vendor,)).fetchone()
        setting = dict(setting_row) if setting_row else {
            "canonical_name": vendor, "aliases_json": "[]", "expected_frequency_days": None,
            "inventory_mode": "unknown", "shopify_store": "tdo", "inventory_location_id": None, "version": 0,
        }
        setting["aliases"] = _json_list(setting.pop("aliases_json", "[]"))
        setting.pop("sender_emails_json", None)
        setting.pop("sender_domains_json", None)
        setting["sender_emails"] = sorted(email_directory["emails"].get(vendor.casefold(), set()))
        setting["sender_domains"] = sorted(email_directory["domains"].get(vendor.casefold(), set()))
        setting.pop("parser_mapping_json", None)
        requests: list[dict[str, Any]] = []
        files = [_file_out(row) for row in conn.execute(
            f"""
            SELECT source.* FROM vendor_source_files source
            WHERE {_visible_source_sql('source')} AND LOWER(source.vendor_name)=LOWER(?)
            ORDER BY COALESCE(received_at,created_at) DESC,id DESC
            """,
            (vendor,),
        ).fetchall()]
        batches = _batch_rows(conn, vendor)
        batch_ids = [str(batch["id"]) for batch in batches]
        if batch_ids:
            event_placeholders = ",".join("?" for _ in batch_ids)
            events = [dict(row) for row in conn.execute(
                f"""
                SELECT * FROM vendor_coverage_events
                 WHERE LOWER(vendor_name)=LOWER(?)
                   AND (batch_id IS NULL OR batch_id IN ({event_placeholders}))
                 ORDER BY created_at DESC,id DESC LIMIT 100
                """,
                (vendor, *batch_ids),
            ).fetchall()]
        else:
            events = [dict(row) for row in conn.execute(
                """
                SELECT * FROM vendor_coverage_events
                 WHERE LOWER(vendor_name)=LOWER(?) AND batch_id IS NULL
                 ORDER BY created_at DESC,id DESC LIMIT 100
                """,
                (vendor,),
            ).fetchall()]
        tasks: list[dict[str, Any]] = []
        if batch_ids:
            placeholders = ",".join("?" for _ in batch_ids)
            try:
                tasks = [dict(row) for row in conn.execute(
                    f"""
                    SELECT id,display_id,title,status,priority,due_date,assignee_id,source_record_id,created_at,updated_at
                    FROM tasks WHERE source_system='vendor_coverage_batch' AND source_record_id IN ({placeholders})
                    ORDER BY created_at DESC
                    """,
                    batch_ids,
                ).fetchall()]
            except sqlite3.Error:
                pass
        returns = [dict(row) for row in conn.execute(
            "SELECT * FROM vendor_return_items WHERE LOWER(vendor_name)=LOWER(?) ORDER BY created_at DESC,id DESC",
            (vendor,),
        ).fetchall()]
        pipeline_row = conn.execute(
            """
            SELECT * FROM vendor_coverage_pipeline_runs
             WHERE scope='vendor' AND vendor_name=? COLLATE NOCASE
             ORDER BY id DESC LIMIT 1
            """,
            (vendor,),
        ).fetchone()
    return {
        "vendor": vendor,
        "tracker": {"vendor_name": vendor, **reference},
        "settings": setting,
        "freshness": _freshness(
            next((file.get("received_at") for file in files if file.get("source_type") == "freshdesk"), None),
            setting.get("expected_frequency_days"),
        ),
        "requests": requests,
        "files": files,
        "batches": batches,
        "events": events,
        "tasks": tasks,
        "returns": returns,
        "pipeline": _pipeline_out(pipeline_row) if pipeline_row else None,
    }


def get_batch(batch_id: int, *, include_all_changes: bool = False) -> dict[str, Any] | None:
    ensure_vendor_coverage_schema()
    with get_db() as conn:
        batch = conn.execute("SELECT vendor_name FROM vendor_work_batches WHERE id=?", (batch_id,)).fetchone()
        if not batch:
            return None
        rows = _batch_rows(
            conn,
            str(batch["vendor_name"]),
            batch_id=batch_id,
            change_limit=None if include_all_changes else BATCH_CHANGE_PREVIEW_LIMIT,
        )
        return rows[0] if rows else None


def _event(
    conn: sqlite3.Connection,
    *, vendor: str, batch_id: int | None, event_type: str, message: str,
    actor: dict[str, Any] | None = None, metadata: dict[str, Any] | None = None,
) -> None:
    actor = actor or {}
    conn.execute(
        """
        INSERT INTO vendor_coverage_events(vendor_name,batch_id,event_type,message,actor_id,actor_name,metadata_json)
        VALUES (?,?,?,?,?,?,?)
        """,
        (
            vendor, batch_id, event_type, message, actor.get("id"),
            str(actor.get("name") or actor.get("email") or "System"), json.dumps(metadata or {}, default=str),
        ),
    )


def update_batch(batch_id: int, version: int, values: dict[str, Any], actor: dict[str, Any]) -> dict[str, Any]:
    allowed = {"owner_id", "owner_name", "due_date", "blocker"}
    updates = {key: values[key] for key in allowed if key in values}
    if not updates:
        batch = get_batch(batch_id)
        if not batch:
            raise KeyError("Batch not found")
        return batch
    assignments = ",".join(f"{key}=?" for key in updates)
    with get_db(write=True) as conn:
        current = conn.execute("SELECT * FROM vendor_work_batches WHERE id=?", (batch_id,)).fetchone()
        if not current:
            raise KeyError("Batch not found")
        changed = conn.execute(
            f"UPDATE vendor_work_batches SET {assignments},version=version+1,updated_at=datetime('now') WHERE id=? AND version=?",
            [*updates.values(), batch_id, version],
        )
        if not changed.rowcount:
            raise RuntimeError("Batch was changed by another user; refresh and try again")
        _event(
            conn, vendor=str(current["vendor_name"]), batch_id=batch_id, event_type="batch_updated",
            message="Assignment or deadline updated", actor=actor, metadata=updates,
        )
    refresh_batch_states(batch_id)
    return get_batch(batch_id) or {}


def decide_batch(batch_id: int, version: int, decision: str, actor: dict[str, Any]) -> dict[str, Any]:
    if decision not in {"approved", "excluded", "pending"}:
        raise ValueError("Decision must be approved, excluded, or pending")
    with get_db(write=True) as conn:
        batch = conn.execute("SELECT * FROM vendor_work_batches WHERE id=?", (batch_id,)).fetchone()
        if not batch:
            raise KeyError("Batch not found")
        updated = conn.execute(
            """
            UPDATE vendor_work_batches
            SET approval_status=?,excluded=?,version=version+1,updated_at=datetime('now')
            WHERE id=? AND version=?
            """,
            (decision, int(decision == "excluded"), batch_id, version),
        )
        if not updated.rowcount:
            raise RuntimeError("Batch was changed by another user; refresh and try again")
        change_decision = "excluded" if decision == "excluded" else decision
        verification = "excluded" if decision == "excluded" else "not_checked"
        conn.execute(
            """
            UPDATE vendor_expected_changes SET approval_status=?,
                verification_status=CASE
                    WHEN ?='excluded' THEN 'excluded'
                    WHEN verification_status='verified' THEN 'verified'
                    ELSE ?
                END,
                updated_at=datetime('now') WHERE batch_id=?
            """,
            (change_decision, decision, verification, batch_id),
        )
        _event(
            conn, vendor=str(batch["vendor_name"]), batch_id=batch_id, event_type="decision",
            message=f"Batch marked {decision}", actor=actor,
        )
    refresh_batch_states(batch_id)
    return get_batch(batch_id) or {}


def add_note(batch_id: int, message: str, actor: dict[str, Any]) -> dict[str, Any]:
    note = str(message or "").strip()
    if not note:
        raise ValueError("Note is required")
    with get_db(write=True) as conn:
        batch = conn.execute("SELECT vendor_name FROM vendor_work_batches WHERE id=?", (batch_id,)).fetchone()
        if not batch:
            raise KeyError("Batch not found")
        _event(conn, vendor=str(batch["vendor_name"]), batch_id=batch_id, event_type="note", message=note, actor=actor)
    return get_batch(batch_id) or {}
