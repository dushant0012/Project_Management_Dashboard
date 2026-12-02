"""
Content - Work importer — Google Sheets only.

Single entry point:
  - sync_content_from_sheet(sheet_id, tab_name) — live pull from the sheet,
    UPSERT into content_data, return counts + IDs of rows eligible for auto
    AI review.

Only the 7 sheet columns that map to DB columns are read; anything else is
ignored. Rows whose URL points to Google Docs / Drive are skipped (we only
want public live URLs).

Sheet → DB column mapping:
  Date           → content_data.date     (normalized YYYY-MM-DD)
  Sheet Live URL → content_data.live_url (UNIQUE key for UPSERT)
  Assigned To    → content_data.employee
  Status         → content_data.status
  Content Type   → content_data.type
  Process        → content_data.process
  AI/Human       → content_data.ai_human
"""
from datetime import datetime

from database import get_db


DOC_PREFIXES = (
    "https://docs.google.com/",
    "http://docs.google.com/",
    "https://drive.google.com/",
    "http://drive.google.com/",
)


def _is_doc_link(url: str) -> bool:
    u = (url or "").lower().strip()
    return any(u.startswith(p) for p in DOC_PREFIXES)


def _normalize_date(raw: str) -> str:
    """Convert '4/27/2026' (M/D/YYYY) → '2026-04-27'. Returns '' if blank, raw if unparseable."""
    raw = (raw or "").strip()
    if not raw:
        return ""
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y", "%m-%d-%Y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return raw


_AUTO_REVIEW_STATUSES = ("Changed", "Posted")


def sync_content_from_sheet(sheet_id: str, tab_name: str) -> dict:
    """Pull the Work tab live from Google Sheets and upsert into content_data.

    Idempotent on `live_url`:
      - New URL → INSERT.
      - Existing URL → UPDATE the mutable fields (employee/status/type/process)
        so sheet edits propagate into the DB without duplicating rows.

    Returns counts plus `auto_queued_ids` — content_data IDs eligible for
    auto AI review (status in Changed/Posted, no completed review yet). The
    caller queues run_ai_review(id) for each via BackgroundTasks.
    """
    from services.sheets import read_sheet

    raw = read_sheet(sheet_id, tab_name)
    if len(raw) < 2:
        headers: list[str] = []
        rows: list[list[str]] = []
    else:
        headers = raw[0]
        rows = raw[1:]

    imported = 0
    updated = 0
    skipped_docs = 0
    skipped_no_url = 0
    # Each entry: {"id": int, "date": "YYYY-MM-DD", "type": str}.
    # Date carried along so the scheduler/log knows what dates' content is
    # being queued without re-querying content_data.
    auto_queued: list[dict] = []

    with get_db() as conn:
        for sheet_row, row_vals in enumerate(rows, start=2):
            row = {h: (row_vals[i] if i < len(row_vals) else "") for i, h in enumerate(headers)}
            url = (row.get("Sheet Live URL") or "").strip()
            if not url:
                skipped_no_url += 1
                continue
            if _is_doc_link(url):
                skipped_docs += 1
                continue

            date_iso = _normalize_date(row.get("Date") or "")
            employee = (row.get("Assigned To") or "").strip()
            status   = (row.get("Status") or "").strip()
            type_    = (row.get("Content Type") or "").strip()
            process  = (row.get("Process") or "").strip()
            ai_human = (row.get("AI/Human") or "").strip()

            conn.execute(
                """
                INSERT INTO content_sheet_rows
                    (sheet_id, sheet_tab, sheet_row, date, live_url, employee, status, type, process, ai_human)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(sheet_id, sheet_tab, sheet_row) DO UPDATE SET
                    date       = excluded.date,
                    live_url   = excluded.live_url,
                    employee   = excluded.employee,
                    status     = excluded.status,
                    type       = excluded.type,
                    process    = excluded.process,
                    ai_human   = excluded.ai_human,
                    imported_at = datetime('now')
                """,
                (sheet_id, tab_name, sheet_row, date_iso, url, employee, status, type_, process, ai_human),
            )

            cur = conn.execute(
                """
                INSERT INTO content_data (date, live_url, employee, status, type, process, ai_human)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(live_url) DO UPDATE SET
                    employee = excluded.employee,
                    status   = excluded.status,
                    type     = excluded.type,
                    process  = excluded.process,
                    ai_human = CASE
                        WHEN content_data.ai_human IS NOT NULL AND content_data.ai_human != ''
                        THEN content_data.ai_human ELSE excluded.ai_human END
                """,
                (date_iso, url, employee, status, type_, process, ai_human),
            )
            # SQLite quirk: ON CONFLICT DO UPDATE leaves lastrowid=0;
            # only INSERT sets lastrowid > 0.
            if cur.lastrowid and cur.rowcount == 1:
                imported += 1
            else:
                updated += 1

            if status in _AUTO_REVIEW_STATUSES:
                cid_row = conn.execute(
                    "SELECT id FROM content_data WHERE live_url = ?", (url,)
                ).fetchone()
                if cid_row:
                    cid = cid_row["id"]
                    existing = conn.execute(
                        "SELECT status FROM content_reviews WHERE content_id = ?",
                        (cid,),
                    ).fetchone()
                    # Only queue rows that have never been reviewed OR previously
                    # failed. Skip 'pending'/'running' (already in flight) and
                    # 'completed'. Previously this re-queued in-flight reviews on
                    # every 5-min poll, causing duplicate AI calls + threadpool
                    # pile-up.
                    if not existing or existing["status"] == "failed":
                        auto_queued.append({"id": cid, "date": date_iso, "type": type_})

    return {
        "imported": imported,
        "updated": updated,
        "skipped_docs": skipped_docs,
        "skipped_no_url": skipped_no_url,
        # Each item: {"id", "date", "type"} — consumers can use the date to
        # display "we're reviewing content from these days".
        "auto_queued": auto_queued,
        "source_rows": len(rows),
    }
