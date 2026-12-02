"""Viktor workflow helpers: run snapshot and invoice queuing.

For a normal workflow run we write three columns so Viktor picks it up:
  E = input value       (what Viktor should process)
  F = custom changes    (optional user notes)
  G = TRUE              (Run it checkbox — Viktor reads this and starts; it clears it when done)

H/I/J (Status, Output, Result) are managed exclusively by Viktor — we never touch them.
"""

from datetime import datetime, timezone
from threading import Lock

from fastapi import HTTPException

from services.sheets import batch_update, batch_write_cells, get_sheet_id_by_title

# Striped locks serialise the invoice read/append/trigger sequence.
_submission_locks = tuple(Lock() for _ in range(64))


def start_workflow(spreadsheet_id: str, sheet_row: int, input_value: str, custom_changes: str) -> dict:
    """Write input + Run it trigger to the Dashboard row, then snapshot existing run IDs.

    Writes:
      Col E = input_value    (what Viktor should process)
      Col F = custom_changes (optional notes)
      Col G = TRUE           (Run it checkbox — Viktor reads this to start; clears it on finish)

    Returns the current Process Log run IDs for this row so the frontend poller
    can detect when Viktor starts a fresh execution (new Run ID not in the snapshot).
    """
    from services.viktor_process_log import find_process_log_run_ids

    if max(len(input_value), len(custom_changes)) > 45000:
        raise HTTPException(status_code=400, detail="Workflow input must fit within a Google Sheet cell (45,000 characters).")

    # Snapshot BEFORE writing so any run already in Process Logs is excluded by the poller.
    previous_run_ids = find_process_log_run_ids(input_value, dashboard_row=sheet_row)
    started_at = datetime.now(timezone.utc).isoformat()

    # Write input value, custom changes, and check the Run it box (G).
    # Three separate single-cell ranges so we never accidentally overwrite
    # H (Status), I (Output), or J (Result) — those belong to Viktor.
    batch_write_cells(spreadsheet_id, [
        {"range": f"'Dashboard'!E{sheet_row}", "values": [[input_value]]},
        {"range": f"'Dashboard'!F{sheet_row}", "values": [[custom_changes]]},
        {"range": f"'Dashboard'!G{sheet_row}", "values": [[True]]},
    ], value_input_option="RAW", retry_on_error=False)

    return {"previous_process_run_ids": previous_run_ids, "started_at": started_at}


def queue_invoice(spreadsheet_id: str, sheet_row: int, request_row: list, dashboard_payload: str) -> None:
    """Persist the invoice request and trigger together, so neither can be orphaned."""
    lock = _submission_locks[hash((spreadsheet_id, sheet_row)) % len(_submission_locks)]
    with lock:
        requests_gid = get_sheet_id_by_title(spreadsheet_id, "Invoice Requests")
        dashboard_gid = get_sheet_id_by_title(spreadsheet_id, "Dashboard")
        if requests_gid is None or dashboard_gid is None:
            raise HTTPException(status_code=404, detail="The invoice request or Dashboard tab is missing.")

        # E:J values: input, custom changes, run checkbox, status, output, result
        trigger_values = [request_row[0], dashboard_payload, True, "Ready", "", ""]

        def cells(values: list) -> list[dict]:
            return [{"userEnteredValue": {"boolValue" if isinstance(value, bool) else "stringValue": value}} for value in values]

        batch_update(spreadsheet_id, [
            {"appendCells": {
                "sheetId": requests_gid,
                "rows": [{"values": cells(request_row)}],
                "fields": "userEnteredValue",
            }},
            {"updateCells": {
                "start": {"sheetId": dashboard_gid, "rowIndex": sheet_row - 1, "columnIndex": 4},
                "rows": [{"values": cells(trigger_values)}],
                "fields": "userEnteredValue",
            }},
        ], retry_on_error=False)
