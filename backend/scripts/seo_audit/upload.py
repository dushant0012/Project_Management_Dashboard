"""Optional: push a folder of audit CSVs to the Google Sheet (one tab per CSV + Summary with status).
python run_audit.py --upload output/2026-12-01   (or output/latest)"""
import csv, os
import config as C
import common
from common import TABS, header, log, retry, sheets


def _tab_ids():
    meta = retry(lambda: sheets().get(spreadsheetId=C.SHEET_ID).execute())
    return {s["properties"]["title"]: s["properties"]["sheetId"] for s in meta["sheets"]}


def _fmt_header(gid):
    return [{"repeatCell": {"range": {"sheetId": gid, "startRowIndex": 0, "endRowIndex": 1},
                            "cell": {"userEnteredFormat": {"textFormat": {"bold": True, "foregroundColor": {"red": 1, "green": 1, "blue": 1}},
                                                           "backgroundColor": {"red": 0.13, "green": 0.2, "blue": 0.33}}},
                            "fields": "userEnteredFormat(textFormat,backgroundColor)"}},
            {"updateSheetProperties": {"properties": {"sheetId": gid, "gridProperties": {"frozenRowCount": 1}}, "fields": "gridProperties.frozenRowCount"}}]


def upload(folder):
    ids = _tab_ids()
    for t in TABS:
        p = os.path.join(folder, os.path.basename(common.csv_path(t)))
        if not os.path.exists(p): continue
        with open(p, newline="", encoding="utf-8-sig") as f: rows = list(csv.reader(f))
        if t not in ids:
            retry(lambda: sheets().batchUpdate(spreadsheetId=C.SHEET_ID, body={"requests": [{"addSheet": {"properties": {"title": t}}}]}).execute())
            ids = _tab_ids(); retry(lambda: sheets().batchUpdate(spreadsheetId=C.SHEET_ID, body={"requests": _fmt_header(ids[t])}).execute())
        retry(lambda: sheets().values().clear(spreadsheetId=C.SHEET_ID, range=f"'{t}'!A1:Z").execute())
        retry(lambda: sheets().values().update(spreadsheetId=C.SHEET_ID, range=f"'{t}'!A1", valueInputOption="RAW", body={"values": rows[:1] or [header(t)]}).execute())
        for i in range(1, len(rows), 5000):
            chunk = rows[i:i + 5000]
            retry(lambda: sheets().values().append(spreadsheetId=C.SHEET_ID, range=f"'{t}'!A1", valueInputOption="RAW",
                                                   insertDataOption="OVERWRITE", body={"values": chunk}).execute())
        log(f"  uploaded {t}: {len(rows) - 1} rows")
    # Summary tab
    if "Summary" not in ids:
        retry(lambda: sheets().batchUpdate(spreadsheetId=C.SHEET_ID, body={"requests": [{"addSheet": {"properties": {"title": "Summary", "index": 0}}}]}).execute())
        ids = _tab_ids()
    vals = [["Issue", "Rows", "Recommended Fix", "Open Tab", "Status"]]
    sp = os.path.join(folder, "Summary.csv")
    status = {}
    if os.path.exists(sp):
        with open(sp, newline="", encoding="utf-8-sig") as f: status = {r[0]: r for r in list(csv.reader(f))[1:]}
    for t in TABS:
        if t not in ids: continue
        s = status.get(t)
        vals.append([t, s[1] if s else f"=MAX(0,COUNTA('{t}'!A:A)-1)", TABS[t][1], f'=HYPERLINK("#gid={ids[t]}","Open →")',
                     s[3] if s else ""])
    retry(lambda: sheets().values().clear(spreadsheetId=C.SHEET_ID, range="Summary!A1:Z").execute())
    retry(lambda: sheets().values().update(spreadsheetId=C.SHEET_ID, range="Summary!A1", valueInputOption="USER_ENTERED", body={"values": vals}).execute())
    retry(lambda: sheets().batchUpdate(spreadsheetId=C.SHEET_ID, body={"requests": _fmt_header(ids["Summary"])}).execute())
    log(f"Sheet updated: https://docs.google.com/spreadsheets/d/{C.SHEET_ID}")
