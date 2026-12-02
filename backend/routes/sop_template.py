from fastapi import APIRouter, Depends

from auth import require_section
import authz

router = APIRouter(
    prefix="/api/sop-template",
    tags=["SOP Template"],
    dependencies=[Depends(authz.require_permission(authz.SOP_VIEW))],
)

from config import settings

def _get_sop_spreadsheet_id() -> str:
    url = getattr(settings, "SOP_SHEET_URL", None)
    if not url:
        return "1iO10OXzFEtpoeGlJolMyWZY07LxzqF_05FS3mOeeReg"
    if "docs.google.com/spreadsheets" in url:
        parts = url.split("/d/")
        if len(parts) > 1:
            sub = parts[1].split("/")
            if sub:
                return sub[0].strip()
    return url.strip()

TAB_GIDS = {
    "AI D": 646670654,
    "Task Master": 0,
    "Daily Task Log": 581666618,
}
TAB_TITLES = {
    "AI D": "AI D",
    "Task Master": "Sheet1",
    "Daily Task Log": "Daily Task Log Filled by Employees",
}
TAB_COL_COUNTS = {
    "AI D": "I",
    "Task Master": "Z",
    "Daily Task Log": "L",
}


@router.get("/sheet")
def get_sop_template_sheet(tab: str = "Task Master", user: dict = Depends(require_section("content"))):
    from services.sheets import get_sheet_title_by_gid, read_sheet

    if tab not in TAB_GIDS:
        tab = "Task Master"

    gid = TAB_GIDS[tab]
    tab_title = TAB_TITLES[tab]
    col_limit = TAB_COL_COUNTS[tab]

    sheet_id = _get_sop_spreadsheet_id()
    resolved_title = get_sheet_title_by_gid(sheet_id, gid) or tab_title
    raw_rows = read_sheet(sheet_id, f"'{resolved_title}'!A1:{col_limit}1000")

    headers = raw_rows[0] if raw_rows else []
    rows = []
    for index, values in enumerate(raw_rows[1:], start=2):
        padded = values + [""] * max(0, len(headers) - len(values))
        if not any(str(cell).strip() for cell in padded):
            continue
        rows.append({
            "sheet_row": index,
            "values": padded[:len(headers)],
        })

    return {
        "spreadsheet_id": sheet_id,
        "sheet_gid": gid,
        "sheet_title": resolved_title,
        "headers": headers,
        "rows": rows,
    }
