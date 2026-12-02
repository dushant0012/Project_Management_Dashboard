import re
from typing import Any

from fastapi import HTTPException

from routes.merchandising.template_sheet import _resolve_named_sheet, _sheet_columns, _sheet_rows
from services.sheets import read_sheet
from services.viktor_process_matching import RequestInputMatcher, contains_request_id, matches_dashboard_row


_STEP_NAMES = (
    "Input Received",
    "Source Selected",
    "Data Checked",
    "Review Required?",
    "Approval Received",
    "Action Completed",
    "Result Verified",
)
_STEP_LINE_REGEX = re.compile(r"^[-•\s]*(?:step\s*)?(\d+)[:.)\s-]+(.*)$", re.IGNORECASE)
_WAITING_NOTES = {
    "not_created_yet": "Waiting for Viktor to create the matching Process Logs row.",
    "previous_runs_only": "Only earlier runs match this request. Waiting for Viktor to create the new run.",
    "input_mismatch": "Process Logs rows exist for this workflow, but none carry the submitted input.",
    "outside_since_window": "Matching Process Logs rows do not contain the requested since marker.",
}


def normalize_process_log_boolean(value: Any) -> bool:
    return str(value).strip().casefold() in {"true", "1", "yes", "y", "checked", "x"}


def _cell(row: dict[str, Any], name: str, column: int) -> Any:
    value = row.get(name)
    return value if value is not None else row.get(f"__col_{column}", "")


def _extract_task_steps(logs_text: str) -> list[tuple[int, str]]:
    if not logs_text or not logs_text.strip():
        return []

    steps: list[tuple[int, str]] = []
    seen: set[int] = set()

    # 1. First attempt: match numbered step lines e.g. "Step 1: ...", "1. ...", "1) ..."
    for line in logs_text.splitlines():
        line = line.strip()
        if not line:
            continue
        m = _STEP_LINE_REGEX.match(line)
        if m:
            num = int(m.group(1))
            title = m.group(2).strip()
            if title and num not in seen:
                seen.add(num)
                steps.append((num, title))

    if steps:
        return steps

    # 2. Second attempt: treat non-empty text lines (cleaned of bullet symbols) as steps
    lines = [re.sub(r"^[-•*\s]+", "", line).strip() for line in logs_text.splitlines() if line.strip()]
    valid_lines = [
        line for line in lines
        if line and not any(line == note for note in _WAITING_NOTES.values())
    ]
    if valid_lines:
        return [(idx, line) for idx, line in enumerate(valid_lines, start=1)]

    return []


def _process_steps(row: dict[str, Any], logs_text: str = "") -> list[dict[str, Any]]:
    extracted = _extract_task_steps(logs_text)

    c1 = normalize_process_log_boolean(_cell(row, "1. Input Received", 3))
    c2 = normalize_process_log_boolean(_cell(row, "2. Source Selected", 4))
    c3 = normalize_process_log_boolean(_cell(row, "3. Data Checked", 5))
    c4 = normalize_process_log_boolean(_cell(row, "4. Review Required?", 6))
    c5 = normalize_process_log_boolean(_cell(row, "5. Approval Received", 7))
    c6 = normalize_process_log_boolean(_cell(row, "6. Action Completed", 8))
    c7 = normalize_process_log_boolean(_cell(row, "7. Result Verified", 9))

    raw_checks = [c1, c2, c3, c4, c5, c6, c7]
    has_any_check = any(raw_checks)
    status_raw = str(_cell(row, "Current Status", 10) or "").strip().lower()
    is_complete = status_raw in {"complete", "completed"}
    # Approval is ONLY required if Column G (c4 / Review Required?) is TRUE and Column H (c5 / Approval Received) is FALSE
    requires_approval_flag = bool(c4 and not c5)

    if not extracted:
        return [
            {
                "number": number,
                "name": name,
                "completed": is_complete or any(raw_checks[number - 1:]),
                "state": "completed" if (is_complete or any(raw_checks[number - 1:])) else ("active" if (requires_approval_flag and number in (4, 5)) else "pending"),
                "requires_approval": requires_approval_flag and number in (4, 5),
            }
            for number, name in enumerate(_STEP_NAMES, start=1)
        ]

    total = len(extracted)
    steps = []
    prev_completed = True

    for idx, (num, title) in enumerate(extracted, start=1):
        # Map step index (1..total) to checkbox slot in raw_checks (0..6)
        check_idx = min(int((idx - 1) * 7 / total), 6)

        # Step is completed if its corresponding check (or any subsequent check) is True.
        # If no checkboxes are populated at all, fallback to overall status completion.
        completed = any(raw_checks[check_idx:]) if has_any_check else is_complete

        # Approval is required ONLY if Column G (c4) is TRUE and Column H (c5) is FALSE
        is_approval_step = bool(requires_approval_flag and (num in (4, 5) or "approval" in title.lower() or "review" in title.lower()))

        if completed:
            state = "completed"
        elif is_approval_step and not completed:
            state = "active"
        elif prev_completed:
            state = "active"
        else:
            state = "pending"

        prev_completed = completed
        steps.append({
            "number": num,
            "name": title,
            "completed": completed,
            "state": state,
            "requires_approval": is_approval_step and not completed,
        })

    return steps


def parse_process_log_row(row: dict[str, Any]) -> dict[str, Any]:
    def text(name: str, column: int) -> str:
        value = _cell(row, name, column)
        return str(value).strip() if value is not None else ""

    sheet_row = row.get("sheet_row")
    run_id = text("Run ID", 0)
    if not run_id and sheet_row:
        run_id = f"ROW-{sheet_row}"

    logs_text = text("Process Logs", 11)

    out_val = text("Output Link", 12) or text("Output document / report", 12) or text("Output link", 13)
    if out_val.upper() in {"TRUE", "FALSE"}:
        out_val = ""

    result_val = text("Result / notes", 14) or text("Result / notes", 13) or text("What changed / result link", 13)
    if result_val.upper() in {"TRUE", "FALSE"}:
        result_val = ""

    return {
        "run_id": run_id,
        "category": text("Category", 1),
        "request_input": text("Request / Input", 2),
        "current_status": text("Current Status", 10) or "Unknown",
        "steps": _process_steps(row, logs_text),
        "process_logs": logs_text,
        "output_link": out_val or None,
        "result_notes": result_val or None,
        "sheet_row": sheet_row,
    }


def fetch_process_log_rows() -> list[dict[str, Any]]:
    """Read current Process Logs without caching a previous execution's state."""
    config, spreadsheet_id, _gid, sheet_name = _resolve_named_sheet("viktor_logs", "Process Logs")
    raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!{config.range_name}")
    if not raw_data:
        return []
    rows = _sheet_rows(raw_data, _sheet_columns(raw_data))
    parsed = [parse_process_log_row(row) for row in rows]
    return [row for row in parsed if row["run_id"] or row["request_input"] or row["process_logs"]]


def _matching_request_input_rows(
    rows: list[dict[str, Any]], request_input: str, *, prefer_exact: bool = True
) -> list[dict[str, Any]]:
    matcher = RequestInputMatcher.from_input(request_input)
    scored = [(matcher.score(row["request_input"]), row) for row in rows]
    best_score = max((score for score, _ in scored), default=0)
    return [row for score, row in scored if score and (not prefer_exact or score == best_score)]


def find_process_log_run_ids(request_input: str, *, dashboard_row: int | None = None) -> list[str]:
    """Snapshot historical runs before submitting a request, regardless of their input format."""
    rows = fetch_process_log_rows()
    if dashboard_row is not None:
        rows = [
            row for row in rows
            if matches_dashboard_row(
                row["run_id"],
                row["request_input"],
                row["process_logs"],
                dashboard_row,
                sheet_row=row.get("sheet_row"),
            )
        ]
    else:
        rows = _matching_request_input_rows(rows, request_input, prefer_exact=False)
    return list(dict.fromkeys(row["run_id"] for row in rows if row["run_id"]))


def _pending_process_log(
    request_input: str, *, category: str, reason: str = "not_created_yet", **context: Any
) -> dict[str, Any]:
    return {
        "run_id": "",
        "category": category,
        "request_input": request_input,
        "current_status": "Waiting for Process Logs",
        "steps": _process_steps({}),
        "process_logs": _WAITING_NOTES[reason],
        "output_link": None,
        "sheet_row": None,
        "pending": True,
        "waiting_reason": reason,
        **context,
    }


def _select_candidate(
    candidates: list[dict[str, Any]], *, allow_ambiguous: bool, **context: Any
) -> dict[str, Any]:
    if not candidates:
        return {}
    if len(candidates) == 1:
        return candidates[0]
    
    # Sort candidates by sheet_row descending so the newest execution row is selected
    sorted_candidates = sorted(
        candidates,
        key=lambda r: (int(r.get("sheet_row") or 0), str(r.get("run_id") or "")),
        reverse=True,
    )
    if allow_ambiguous:
        # If user explicitly asked for ambiguity resolution (e.g. choosing manually), return candidate list with newest first
        return {"ambiguous": True, "candidate_count": len(sorted_candidates), "candidates": sorted_candidates, **context}
    # By default return the newest execution
    return sorted_candidates[0]



def _outside_since_marker(row: dict[str, Any], since: str) -> bool:
    return bool(since and since not in row["run_id"].casefold() and since not in row["process_logs"].casefold())


def _matches_dashboard_input(row: dict[str, Any], matcher: RequestInputMatcher) -> bool:
    if matcher.conflicts_with(row["request_input"]):
        return False
    return bool(matcher.score(row["request_input"]) or matcher.matches_process_notes(row["process_logs"]))


def _discover_dashboard_process(
    rows: list[dict[str, Any]], dashboard_row: int, request_input: str,
    excluded: set[str], since: str, allow_ambiguous: bool,
) -> dict[str, Any]:
    matching_rows = [
        row for row in rows
        if matches_dashboard_row(
            row["run_id"],
            row["request_input"],
            row["process_logs"],
            dashboard_row,
            sheet_row=row.get("sheet_row"),
        )
    ]
    matcher = RequestInputMatcher.from_input(request_input)
    excluded_count = input_mismatches = outside_since = 0
    candidates = []
    for row in matching_rows:
        if row["run_id"].casefold() in excluded:
            excluded_count += 1
        elif request_input and not _matches_dashboard_input(row, matcher):
            input_mismatches += 1
        elif _outside_since_marker(row, since):
            outside_since += 1
        else:
            candidates.append(row)
    if candidates:
        if len(candidates) > 1:
            exact_slot = [c for c in candidates if c.get("sheet_row") == dashboard_row]
            if len(exact_slot) == 1:
                return exact_slot[0]
        return _select_candidate(candidates, allow_ambiguous=allow_ambiguous, dashboard_row=dashboard_row)

    if outside_since:
        reason = "outside_since_window"
    elif input_mismatches:
        reason = "input_mismatch"
    elif excluded_count:
        reason = "previous_runs_only"
    else:
        reason = "not_created_yet"
    return _pending_process_log(
        request_input, category="Dashboard", reason=reason,
        dashboard_row=dashboard_row, rows_for_dashboard_row=len(matching_rows),
    )


def _discover_request_process(
    rows: list[dict[str, Any]], request_id: str, request_input: str,
    excluded: set[str], since: str, allow_ambiguous: bool,
) -> dict[str, Any]:
    context = {"request_id": request_id} if request_id else {}
    if request_id:
        matching_rows = [
            row for row in rows
            if any(contains_request_id(row[key], request_id) for key in ("run_id", "request_input", "process_logs", "category"))
        ]
    else:
        matching_rows = _matching_request_input_rows(rows, request_input, prefer_exact=False)
    available = [row for row in matching_rows if row["run_id"].casefold() not in excluded]
    candidates = [row for row in available if not _outside_since_marker(row, since)]

    if not request_id:
        candidates = _matching_request_input_rows(candidates, request_input)
    if candidates:
        return _select_candidate(candidates, allow_ambiguous=allow_ambiguous, **context)

    reason = "not_created_yet"
    if available:
        reason = "outside_since_window"
    elif matching_rows:
        reason = "previous_runs_only"
    return _pending_process_log(
        request_input or request_id, category="New Task Request", reason=reason, **context
    )


def _enrich_new_task_request_output(
    res: dict[str, Any], target_id: str, all_process_rows: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    if not target_id or not res or not isinstance(res, dict):
        return res

    try:
        config, spreadsheet_id, _, sheet_name = _resolve_named_sheet("viktor_logs", "New Task Requests")
        raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!A1:ZZ")
        if not raw_data:
            return res
        rows = _sheet_rows(raw_data, _sheet_columns(raw_data))
        target_row = None
        for row in rows:
            req_id = str(_cell(row, "Request ID", 0) or "").strip()
            req_input = str(_cell(row, "Detailed prompt / instructions", 2) or "").strip()
            if (req_id and contains_request_id(req_id, target_id)) or (req_input and contains_request_id(req_input, target_id)):
                target_row = row
                break

        if target_row:
            col_h_status = str(_cell(target_row, "Status", 7) or _cell(target_row, "__col_7", 7) or "").strip()
            out_link = str(_cell(target_row, "Output link", 13) or _cell(target_row, "__col_13", 13) or "").strip()
            res_notes = str(_cell(target_row, "Result / notes", 14) or _cell(target_row, "__col_14", 14) or "").strip()

            col_h_upper = col_h_status.upper()
            res_notes_upper = res_notes.upper()
            logs_upper = str(res.get("process_logs") or "").upper()
            res_obj_notes_upper = str(res.get("result_notes") or "").upper()

            is_duplicate = any("DUPLICATE" in t or "REUSED" in t for t in (col_h_upper, res_notes_upper, logs_upper, res_obj_notes_upper))
            search_text = f"{col_h_status} {res_notes} {res.get('process_logs') or ''} {res.get('result_notes') or ''}"
            matches = re.findall(r'NTR-[A-Za-z0-9\-]+', search_text, re.IGNORECASE)
            ref_id = next((m for m in matches if m.casefold() != target_id.casefold()), "")

            if is_duplicate or ref_id:
                process_rows = all_process_rows if all_process_rows is not None else fetch_process_log_rows()
                reused_log = None
                if ref_id:
                    matching_reused = [
                        pr for pr in process_rows
                        if any(contains_request_id(pr[k], ref_id) for k in ("run_id", "request_input", "process_logs", "category"))
                    ]
                    if matching_reused:
                        reused_log = _select_candidate(matching_reused, allow_ambiguous=False)

                steps = []
                if reused_log and reused_log.get("steps"):
                    steps = [dict(s, completed=True, state="completed") for s in reused_log["steps"]]
                elif res.get("steps"):
                    steps = [dict(s, completed=True, state="completed") for s in res["steps"]]
                else:
                    steps = _process_steps({})
                    for s in steps:
                        s["completed"] = True
                        s["state"] = "completed"

                res["run_id"] = target_id
                res["current_status"] = "Completed"
                res["steps"] = steps
                res["pending"] = False
                res["waiting_reason"] = None
                res["process_logs"] = (reused_log.get("process_logs") if reused_log else "") or col_h_status or f"Reused verified result from {ref_id or 'previous run'}"
                if out_link and out_link.upper() not in {"TRUE", "FALSE"}:
                    res["output_link"] = out_link
                else:
                    res["output_link"] = reused_log.get("output_link") if reused_log else None
                if res_notes and res_notes.upper() not in {"TRUE", "FALSE"}:
                    res["result_notes"] = res_notes
                else:
                    res["result_notes"] = reused_log.get("result_notes") if reused_log else None
                return res

            # Non-duplicate requests
            if res.get("pending"):
                return res

            steps = res.get("steps") or []
            all_completed = bool(steps and all(s.get("completed") for s in steps))
            status_lower = str(res.get("current_status") or "").strip().lower()
            is_settled = all_completed or status_lower in {"complete", "completed", "failed", "error", "done", "finished", "needs setup"}
            if not is_settled:
                res["output_link"] = None
                res["result_notes"] = None
                return res

            if out_link and out_link.upper() not in {"TRUE", "FALSE"}:
                res["output_link"] = out_link
            if res_notes and res_notes.upper() not in {"TRUE", "FALSE"}:
                res["result_notes"] = res_notes

    except Exception as exc:
        print(f"[ViktorProcessLog] Failed to enrich new task request output: {exc}")
    return res


def _enrich_dashboard_process_output(res: dict[str, Any], dashboard_row: int | None) -> dict[str, Any]:
    if not dashboard_row or not res or not isinstance(res, dict) or res.get("pending"):
        return res
    steps = res.get("steps") or []
    all_completed = bool(steps and all(s.get("completed") for s in steps))
    status_lower = str(res.get("current_status") or "").strip().lower()
    is_settled = all_completed or status_lower in {"complete", "completed", "failed", "error", "done", "finished", "needs setup"}
    if not is_settled:
        res["output_link"] = None
        res["result_notes"] = None
        return res

    try:
        config, spreadsheet_id, _, sheet_name = _resolve_named_sheet("viktor_logs", "Dashboard")
        raw_data = read_sheet(spreadsheet_id, f"'{sheet_name}'!A1:ZZ")
        if raw_data:
            rows = _sheet_rows(raw_data, _sheet_columns(raw_data))
            for idx, row in enumerate(rows):
                s_row = row.get("sheet_row") or (idx + 2)
                if s_row == dashboard_row:
                    out_col_i = str(_cell(row, "Output document / report", 8) or _cell(row, "__col_8", 8) or "").strip()
                    res_col_j = str(_cell(row, "What changed / result link", 9) or _cell(row, "__col_9", 9) or "").strip()
                    if out_col_i and out_col_i.upper() not in {"TRUE", "FALSE"}:
                        res["output_link"] = out_col_i
                    if res_col_j and res_col_j.upper() not in {"TRUE", "FALSE"}:
                        res["result_notes"] = res_col_j
                    break
    except Exception as exc:
        print(f"[ViktorProcessLog] Failed to enrich dashboard process output: {exc}")
    return res


def get_process_log(
    run_id: str | None = None,
    request_id: str | None = None,
    dashboard_row: int | None = None,
    since: str | None = None,
    request_input: str | None = None,
    allow_ambiguous: bool = False,
    exclude_run_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Exact runs are authoritative; discovery waits or reports ambiguity without guessing."""
    run_id = (run_id or "").strip()
    request_id = (request_id or "").strip()
    request_input = (request_input or "").strip()
    since = (since or "").strip().casefold()
    if dashboard_row is not None and (type(dashboard_row) is not int or dashboard_row < 2):
        raise HTTPException(status_code=400, detail="dashboard_row must identify a data row (2 or greater).")
    if not run_id and not request_id and dashboard_row is None and not request_input:
        raise HTTPException(status_code=400, detail="Must specify run_id, request_id, dashboard_row, or request_input.")

    target_ntr_id = request_id or (run_id if "NTR-" in run_id.upper() else "")

    rows = fetch_process_log_rows()
    if run_id:
        for row in rows:
            if row["run_id"].strip().casefold() == run_id.casefold():
                enriched = _enrich_new_task_request_output(row, target_ntr_id, rows)
                return _enrich_dashboard_process_output(enriched, dashboard_row or row.get("sheet_row"))
        # Fallback for New Task Requests: if run_id matches a request_id pattern (e.g. NTR-...), search Column C / request input
        if "NTR-" in run_id.upper():
            res = _discover_request_process(rows, run_id, "", set(), since, allow_ambiguous)
            return _enrich_new_task_request_output(res, target_ntr_id, rows)
        raise HTTPException(status_code=404, detail=f"Process Log run '{run_id}' not found.")

    rows = [row for row in rows if row["run_id"].strip() or row["request_input"].strip() or row["process_logs"].strip()]
    excluded = {value.strip().casefold() for value in (exclude_run_ids or []) if value.strip()}
    if dashboard_row is not None and not request_id:
        res = _discover_dashboard_process(rows, dashboard_row, request_input, excluded, since, allow_ambiguous)
        return _enrich_dashboard_process_output(res, dashboard_row)
    res = _discover_request_process(rows, request_id, request_input, excluded, since, allow_ambiguous)
    return _enrich_new_task_request_output(res, target_ntr_id, rows)
