"""Read-only bot activity and reports linked from the staff activity sheet."""
import re
from datetime import date, datetime, timedelta, timezone
from services.sheets import read_sheet_cached, get_spreadsheet_sheets_metadata

SOURCE_ID = "1aHCnKT3Yxmd-U_9bBEHXdtWfr5Dp_ry9mzAMrgFVahM"
SOURCE_GID = 157876218
SOURCE_URL = f"https://docs.google.com/spreadsheets/d/{SOURCE_ID}/edit#gid={SOURCE_GID}"


def sheet_id(value):
    match = re.search(r"https://docs\.google\.com/spreadsheets/d/([\w-]+)", str(value))
    return match.group(1) if match else None


def worksheets(spreadsheet_id):
    sheets = get_spreadsheet_sheets_metadata(spreadsheet_id)
    if not sheets:
        raise ValueError("Unable to read worksheets. Share this spreadsheet with the dashboard's Google account.")
    return [{**s["properties"], "merges": s.get("merges", [])} for s in sheets if s.get("properties", {}).get("sheetType", "GRID") == "GRID"]


def activity_from_rows(rows):
    if not rows:
        return []
    normalize = lambda value: re.sub(r"[^a-z0-9]", "", str(value).lower())
    header_index = next((i for i, row in enumerate(rows[:20]) if "botname" in [normalize(c) for c in row]), None)
    if header_index is None:
        raise ValueError("The staff report needs a 'bot name' header.")
    headers = [normalize(c) for c in rows[header_index]]
    fields = {"bot": "botname", "skill": "skillname", "what": "whatitdid", "quantity": "howmanyitdid", "report_url": "fullreportsheetlink", "last_ran": "lastran", "last_updated": "lastupdated"}
    result = []
    for number, row in enumerate(rows[header_index + 1:], header_index + 2):
        record = {key: str(row[headers.index(header)]).strip() if header in headers and headers.index(header) < len(row) else "" for key, header in fields.items()}
        if not record["bot"]:
            continue
        report_id = sheet_id(record["report_url"])
        record.update(id=str(number), report_id=report_id)
        # Only Google spreadsheet URLs are ever rendered as links.
        record["report_url"] = f"https://docs.google.com/spreadsheets/d/{report_id}/edit" if report_id else ""
        result.append(record)
    return result


def activity(force_refresh=False):
    tab = next((s for s in worksheets(SOURCE_ID) if s["sheetId"] == SOURCE_GID), None)
    if not tab:
        raise ValueError("Staff report worksheet was not found.")
    title = tab["title"].replace("'", "''")
    return {"source_url": SOURCE_URL, "activities": activity_from_rows(read_sheet_cached(SOURCE_ID, f"'{title}'!A1:Z10000", ttl=60, force_refresh=force_refresh))}


def authorized_report(report_id):
    if report_id not in {r["report_id"] for r in activity()["activities"]}:
        raise PermissionError("This report is not linked from the staff activity sheet.")
    return worksheets(report_id)


def report_date(value):
    """Read the leading calendar date, including sheet period labels with times."""
    text = str(value).strip()
    for pattern, formats in [
        (r"\d{4}-\d{2}-\d{2}", ("%Y-%m-%d",)),
        (r"[A-Za-z]+\s+\d{1,2},?\s+\d{4}", ("%b %d %Y", "%B %d %Y")),
        (r"\d{1,2}\s+[A-Za-z]+\s+\d{4}", ("%d %b %Y", "%d %B %Y")),
        (r"\d{1,2}/\d{1,2}/\d{4}", ("%m/%d/%Y",)),
    ]:
        match = re.match(pattern, text)
        if match:
            for fmt in formats:
                try:
                    return datetime.strptime(match.group().replace(",", ""), fmt).date()
                except ValueError:
                    pass
    return None


def date_window(period, today=None):
    today = today or datetime.now(timezone(timedelta(hours=5, minutes=30))).date()
    if period == "12m":
        try:
            start = today.replace(year=today.year - 1)
        except ValueError:
            start = date(today.year - 1, 2, 28)
        return start + timedelta(days=1), today
    return today - timedelta(days=int(period[:-1]) - 1), today


def report_rows(report_id, gid, offset, limit, force_refresh=False, period=None, *, start_date=None, end_date=None):
    tab = next((s for s in authorized_report(report_id) if s["sheetId"] == gid), None)
    if not tab:
        raise ValueError("Worksheet not found.")
    window = None
    if start_date is not None or end_date is not None:
        if period or start_date is None or end_date is None:
            raise ValueError("Provide either a reporting period or both start and end dates.")
        if start_date > end_date:
            raise ValueError("Start date must be on or before the end date.")
        window = start_date, end_date
    elif period:
        window = date_window(period)
    title = tab["title"].replace("'", "''")
    header_count = max([1] + [m.get("endRowIndex", 1) for m in tab["merges"] if m.get("startRowIndex", 0) == 0 and m.get("endRowIndex", 1) <= 10])
    if window:
        combined = read_sheet_cached(report_id, f"'{title}'!A1:BZ", ttl=60, force_refresh=force_refresh)
        raw_headers, rows = combined[:header_count], combined[header_count:]
    elif offset == 0:
        # One round trip supplies both the grouped headings and first page.
        combined = read_sheet_cached(report_id, f"'{title}'!A1:BZ{header_count + limit + 1}", ttl=60, force_refresh=force_refresh)
        raw_headers, rows = combined[:header_count], combined[header_count:]
    else:
        raw_headers = read_sheet_cached(report_id, f"'{title}'!A1:BZ{header_count}", ttl=300, force_refresh=force_refresh)
        rows = read_sheet_cached(report_id, f"'{title}'!A{offset + header_count + 1}:BZ{offset + header_count + limit + 1}", ttl=60, force_refresh=force_refresh)
    width = max([len(r) for r in raw_headers + rows] or [0])
    grid = [(r + [""] * width)[:width] for r in raw_headers]
    for merge in tab["merges"]:
        start = merge.get("startRowIndex", 0)
        col = merge.get("startColumnIndex", 0)
        if start >= len(grid) or col >= width:
            continue
        for y in range(start, min(merge.get("endRowIndex", start + 1), len(grid))):
            for x in range(col, min(merge.get("endColumnIndex", col + 1), width)):
                grid[y][x] = grid[start][col]
    headers = [" / ".join(dict.fromkeys(str(r[c]) for r in grid if r[c])) or f"Column {c + 1}" for c in range(width)]
    if window:
        start, end = window
        date_column = next((i for i, header in enumerate(headers) if re.search(r"\b(period|date|timestamp|last ran|last updated|created at)\b", header, re.I)), None)
        indexed = [(header_count + i + 1, row) for i, row in enumerate(rows) if any(str(cell).strip() for cell in row)]
        undated = 0
        matching = []
        for number, row in indexed:
            value = report_date(row[date_column]) if date_column is not None and date_column < len(row) else None
            if value is None:
                undated += 1
            if value is None or start <= value <= end:
                matching.append((number, row))
        page = matching[offset:offset + limit]
        return {"headers": headers, "rows": [r for _, r in page], "row_numbers": [n for n, _ in page],
                "has_more": offset + limit < len(matching), "offset": offset, "first_row": page[0][0] if page else 1,
                "title": tab["title"], "column_limit": 78, "undated_count": undated, "date_column": headers[date_column] if date_column is not None else None,
                "date_from": start.isoformat(), "date_to": end.isoformat()}
    return {"headers": headers, "rows": rows[:limit], "has_more": len(rows) > limit, "offset": offset, "first_row": offset + header_count + 1, "title": tab["title"], "column_limit": 78}
