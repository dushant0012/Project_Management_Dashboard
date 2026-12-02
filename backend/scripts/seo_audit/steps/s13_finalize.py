"""Step 13 - remove repeated rows, then write the "Audit Summary" tab in the Google Sheet
(issue, rows found, recommended fix, status, link to the tab). Local CSV copy: Summary.csv + seo_audit_output/latest."""
import csv, os
import config as C
import common
from common import TABS, TODAY, _tab, _write, ensure_tab, log, publish_latest, read_tab, retry, run_dir, sheet_write, sheets


def run(args):
    summary = []
    for t in TABS:
        ensure_tab(t)
        rows = read_tab(t)
        seen, keep = set(), []
        for r in rows:
            k = tuple(r[:-1]) if t not in common.NO_DATE else tuple(r)
            if k not in seen: seen.add(k); keep.append(r)
        if len(keep) != len(rows):
            _write(t, keep, "w"); log(f"  {t}: removed {len(rows) - len(keep)} repeated rows")
            sheet_write(t, keep, replace=True)
        count = (len([r for r in keep if not (r[1].startswith("OK") or r[1].startswith("None"))])
                 if t == "Site-wide Issues" else len(keep))
        summary.append([t, count, TABS[t][1], "Action needed" if count else "Checked - no issues found"])
    with open(os.path.join(run_dir(), "Summary.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f); w.writerow(["Issue", "Rows", "Recommended Fix", "Status"]); w.writerows(summary)
    publish_latest()
    if C.OUTPUT_MODE == "sheet": write_summary(summary)
    log(f"done. Sheet: https://docs.google.com/spreadsheets/d/{common.SHEET_ID}   (local copy: {run_dir()})")


def write_summary(summary):
    """Audit Summary tab: created if missing, refreshed each run (only this script's tab)."""
    meta = retry(lambda: sheets().get(spreadsheetId=common.SHEET_ID, fields="sheets.properties").execute())
    ids = {s["properties"]["title"]: s["properties"]["sheetId"] for s in meta["sheets"]}
    name = C.SUMMARY_TAB
    vals = [["Issue", "Rows Found", "Recommended Fix", "Status", "Sheet Tab", "Last Audit"]]
    for t, count, fix, status in summary:
        title = common.target_tab(t)
        gid = ids.get(title)
        link = f'=HYPERLINK("#gid={gid}","{title}")' if gid is not None else title
        vals.append([t, count, fix, status, link, TODAY])
    if name not in ids:
        r = retry(lambda: sheets().batchUpdate(spreadsheetId=common.SHEET_ID, body={"requests": [
            {"addSheet": {"properties": {"title": name, "gridProperties": {"frozenRowCount": 1}}}}]}).execute())
        ids[name] = r["replies"][0]["addSheet"]["properties"]["sheetId"]
        common._mark_own(name)
    elif name not in common._own_tabs():
        log(f"  '{name}' exists but was not made by this script - not overwritten"); return
    gid = ids[name]
    retry(lambda: sheets().values().clear(spreadsheetId=common.SHEET_ID, range=f"'{name}'!A1:Z").execute())
    retry(lambda: sheets().values().update(spreadsheetId=common.SHEET_ID, range=f"'{name}'!A1", valueInputOption="USER_ENTERED",
                                           body={"values": vals}).execute())
    rng = {"sheetId": gid, "startRowIndex": 1, "endRowIndex": len(vals), "startColumnIndex": 3, "endColumnIndex": 4}
    old = [s for s in retry(lambda: sheets().get(spreadsheetId=common.SHEET_ID, fields="sheets(properties.sheetId,conditionalFormats)").execute())["sheets"]
           if s["properties"]["sheetId"] == gid][0].get("conditionalFormats", [])
    reqs = [{"deleteConditionalFormatRule": {"sheetId": gid, "index": 0}} for _ in old] + [
        {"repeatCell": {"range": {"sheetId": gid, "startRowIndex": 0, "endRowIndex": 1}, "cell": {"userEnteredFormat": {
            "textFormat": {"bold": True, "foregroundColor": {"red": 1, "green": 1, "blue": 1}}, "backgroundColor": {"red": 0.13, "green": 0.2, "blue": 0.33}}},
            "fields": "userEnteredFormat(textFormat,backgroundColor)"}},
        {"updateDimensionProperties": {"range": {"sheetId": gid, "dimension": "COLUMNS", "startIndex": 0, "endIndex": 5},
                                       "properties": {"pixelSize": 260}, "fields": "pixelSize"}},
        {"addConditionalFormatRule": {"rule": {"ranges": [rng], "booleanRule": {"condition": {"type": "TEXT_STARTS_WITH", "values": [{"userEnteredValue": "Checked"}]},
                                                                               "format": {"backgroundColor": {"red": 0.85, "green": 0.95, "blue": 0.85}}}}, "index": 0}},
        {"addConditionalFormatRule": {"rule": {"ranges": [rng], "booleanRule": {"condition": {"type": "TEXT_EQ", "values": [{"userEnteredValue": "Action needed"}]},
                                                                               "format": {"backgroundColor": {"red": 0.99, "green": 0.88, "blue": 0.86}}}}, "index": 1}}]
    retry(lambda: sheets().batchUpdate(spreadsheetId=common.SHEET_ID, body={"requests": reqs}).execute())
    log(f"  sheet: '{name}' updated ({len(summary)} issues)")
