import re
from datetime import datetime
from urllib.parse import urlparse, parse_qs
from fastapi import HTTPException
from config import settings
from services.sheets import read_sheet_cached

def _extract_spreadsheet_id(url: str) -> str:
    if not url:
        raise HTTPException(status_code=404, detail="Workfolio sheet URL not configured")
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url)
    if not match:
        raise HTTPException(status_code=500, detail="Invalid Workfolio sheet URL in config")
    return match.group(1)

def parse_time_to_min(t_str: str) -> int:
    if not t_str or str(t_str).strip() in ("—", "-", "", "None"):
        return 0
    t_str = str(t_str).strip()
    m_h = re.search(r"(\d+)\s*h", t_str)
    m_m = re.search(r"(\d+)\s*m", t_str)
    m_s = re.search(r"(\d+)\s*s", t_str)
    h = int(m_h.group(1)) if m_h else 0
    m = int(m_m.group(1)) if m_m else 0
    s = int(m_s.group(1)) if m_s else 0
    total_sec = h * 3600 + m * 60 + s
    return round(total_sec / 60)

def format_min_to_hm(mins: int) -> str:
    if mins <= 0:
        return "00h 00m"
    h = mins // 60
    m = mins % 60
    return f"{h:02d}h {m:02d}m"


def format_sec_to_hms(total_sec: int) -> str:
    total_sec = max(0, int(total_sec or 0))
    hours, remainder = divmod(total_sec, 3600)
    minutes, seconds = divmod(remainder, 60)
    return f"{hours:02d}h {minutes:02d}m {seconds:02d}s"

def parse_date_info(date_raw: str):
    s = str(date_raw or "").strip()
    if not s or s in ("Date", "Employee"):
        return None
    # Try ISO YYYY-MM-DD
    dt = None
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        try:
            dt = datetime.strptime(s, "%Y-%m-%d")
        except Exception:
            pass
    # Try "Aug 10, 2026"
    if not dt:
        try:
            dt = datetime.strptime(s, "%b %d, %Y")
        except Exception:
            pass
    # Try "August 10, 2026"
    if not dt:
        try:
            dt = datetime.strptime(s, "%B %d, %Y")
        except Exception:
            pass
            
    if dt:
        iso = dt.strftime("%Y-%m-%d")
        day_name = dt.strftime("%a")
        full_day_name = dt.strftime("%A")
        display_date = dt.strftime("%b %d")
        return {
            "date": iso,
            "displayDate": display_date,
            "dayName": day_name,
            "fullDayName": full_day_name,
            "dt": dt
        }
    return {
        "date": s,
        "displayDate": s,
        "dayName": "",
        "fullDayName": s,
        "dt": datetime.max
    }

def fetch_workfolio_sheet(force_refresh: bool = False) -> dict:
    url = getattr(settings, "WORKFOLIO_PRODUCTIVITY_SHEET_URL", "")
    spreadsheet_id = _extract_spreadsheet_id(url)
    
    # 1. Fetch raw data from cache or Google Sheets API
    dp_rows = read_sheet_cached(
        spreadsheet_id=spreadsheet_id,
        range_name="Daily Productivity!A:F",
        ttl=300,
        force_refresh=force_refresh
    )
    
    asu_rows = read_sheet_cached(
        spreadsheet_id=spreadsheet_id,
        range_name="Apps & Sites Usage!A:E",
        ttl=300,
        force_refresh=force_refresh
    )
    
    # 2. Parse title and period
    title = "WORKFOLIO DAILY PRODUCTIVITY"
    if dp_rows and dp_rows[0] and dp_rows[0][0]:
        title = str(dp_rows[0][0]).strip()
        
    period = ""
    period_match = re.search(r"\|\s*(.+)$", title)
    if period_match:
        period = period_match.group(1).strip()
    
    employees = {}
    date_map = {} # date_iso -> date_info dict
    
    # 3. Parse Daily Productivity
    # Format 1 (Tabular): Row 3 header = ['Employee', 'Date', 'Work Time', 'Status', 'Idle Time', ...]
    # Format 2 (Legacy Block): Employee header row has "worked day(s)"
    if dp_rows:
        for row in dp_rows[2:]:
            if not row or not any(row):
                continue
            c0 = str(row[0]).strip() if len(row) > 0 else ""
            c1 = str(row[1]).strip() if len(row) > 1 else ""
            
            if not c0 or c0 in ("Employee", "Date", "DAILY PRODUCTIVITY"):
                continue
                
            # Block header check
            if "worked day(s)" in c1:
                curr_emp = c0 or "Abhishek Singh"
                if curr_emp not in employees:
                    employees[curr_emp] = {"name": curr_emp, "daysMap": {}, "appDays": {}}
                continue
                
            # Check if row is Tabular record: c0 = Employee Name, c1 = Date
            d_info = parse_date_info(c1)
            if d_info and c0 and not c0.startswith("Reported work"):
                emp_name = c0
                if emp_name not in employees:
                    employees[emp_name] = {"name": emp_name, "daysMap": {}, "appDays": {}}
                    
                date_map[d_info["date"]] = d_info
                work_str = str(row[2]).strip() if len(row) > 2 and row[2] else "00h 00m"
                status_str = str(row[3]).strip() if len(row) > 3 and row[3] else "Unsure"
                idle_str = str(row[4]).strip() if len(row) > 4 and row[4] else "00h 00m"
                issue_str = str(row[5]).strip() if len(row) > 5 and row[5] else "—"
                
                work_min = parse_time_to_min(work_str)
                idle_min = parse_time_to_min(idle_str)
                
                employees[emp_name]["daysMap"][d_info["date"]] = {
                    "date": d_info["date"],
                    "displayDate": d_info["displayDate"],
                    "dayName": d_info["dayName"],
                    "fullDayName": d_info["fullDayName"],
                    "work": work_str,
                    "workMin": work_min,
                    "status": status_str,
                    "idle": idle_str,
                    "idleMin": idle_min,
                    "issue": issue_str
                }
                continue
                
            # Legacy block record check: c0 = Date
            d_info_block = parse_date_info(c0)
            if d_info_block and len(employees) > 0:
                last_emp = list(employees.keys())[-1]
                date_map[d_info_block["date"]] = d_info_block
                work_str = c1 or "00h 00m"
                status_str = str(row[2]).strip() if len(row) > 2 and row[2] else "Unsure"
                idle_str = str(row[3]).strip() if len(row) > 3 and row[3] else "00h 00m"
                issue_str = str(row[4]).strip() if len(row) > 4 and row[4] else "—"
                
                work_min = parse_time_to_min(work_str)
                idle_min = parse_time_to_min(idle_str)
                
                employees[last_emp]["daysMap"][d_info_block["date"]] = {
                    "date": d_info_block["date"],
                    "displayDate": d_info_block["displayDate"],
                    "dayName": d_info_block["dayName"],
                    "fullDayName": d_info_block["fullDayName"],
                    "work": work_str,
                    "workMin": work_min,
                    "status": status_str,
                    "idle": idle_str,
                    "idleMin": idle_min,
                    "issue": issue_str
                }

    # 4. Parse Apps & Sites Usage
    # Format 1 (Tabular): Row 3 header = ['Employee', 'Date', 'App / Site', 'Duration', 'Classification']
    if asu_rows:
        for row in asu_rows[2:]:
            if not row or not any(row):
                continue
            c0 = str(row[0]).strip() if len(row) > 0 else ""
            c1 = str(row[1]).strip() if len(row) > 1 else ""
            c2 = str(row[2]).strip() if len(row) > 2 else ""
            c3 = str(row[3]).strip() if len(row) > 3 else ""
            c4 = str(row[4]).strip() if len(row) > 4 else ""
            
            if not c0 or c0 in ("Employee", "Date", "App / Site", "APPS & SITES USAGE"):
                continue
                
            d_info = parse_date_info(c1)
            if d_info and c0 and c2: # Tabular row: Employee, Date, App, Duration, Classification
                emp_name = c0
                if emp_name not in employees:
                    employees[emp_name] = {"name": emp_name, "daysMap": {}, "appDays": {}}
                    
                date_iso = d_info["date"]
                if date_iso not in employees[emp_name]["appDays"]:
                    employees[emp_name]["appDays"][date_iso] = {
                        "p": 0, "n": 0, "u": 0, "apps": []
                    }
                    
                dur_min = parse_time_to_min(c3)
                cls_str = c4 if c4 in ("Productive", "Neutral", "Unproductive") else "Neutral"
                
                employees[emp_name]["appDays"][date_iso]["apps"].append({
                    "app": c2,
                    "dur": c3,
                    "durMin": dur_min,
                    "cls": cls_str
                })

    # 5. Build structured sorted dates array for the header
    sorted_date_objects = sorted(date_map.values(), key=lambda x: x["dt"])
    header_dates = [
        {
            "date": d["date"],
            "displayDate": d["displayDate"],
            "dayName": d["dayName"],
            "fullDayName": d["fullDayName"]
        }
        for d in sorted_date_objects
    ]

    # 6. Aggregate & Format Final Employee Output
    final_employees = {}
    for emp_name, emp_data in employees.items():
        days_list = []
        total_work_min = 0
        total_idle_min = 0
        days_worked_count = 0
        
        # Fill days for all dates found in header_dates
        for d_hdr in header_dates:
            d_iso = d_hdr["date"]
            if d_iso in emp_data["daysMap"]:
                d_obj = emp_data["daysMap"][d_iso]
            else:
                d_obj = {
                    "date": d_hdr["date"],
                    "displayDate": d_hdr["displayDate"],
                    "dayName": d_hdr["dayName"],
                    "fullDayName": d_hdr["fullDayName"],
                    "work": "00h 00m",
                    "workMin": 0,
                    "status": "Unsure",
                    "idle": "00h 00m",
                    "idleMin": 0,
                    "issue": "—"
                }
            days_list.append(d_obj)
            total_work_min += d_obj["workMin"]
            total_idle_min += d_obj["idleMin"]
            if d_obj["workMin"] > 0 or d_obj["status"] == "Productive":
                days_worked_count += 1

        # Aggregate App & Site Usage per day & for whole week
        weekly_apps_map = {} # app_name -> { app, durMin, cls }
        p_min_sum = 0
        n_min_sum = 0
        u_min_sum = 0
        
        for date_iso, app_day_obj in emp_data["appDays"].items():
            apps_list = app_day_obj["apps"]
            p_day = sum(a["durMin"] for a in apps_list if a["cls"] == "Productive")
            n_day = sum(a["durMin"] for a in apps_list if a["cls"] == "Neutral")
            u_day = sum(a["durMin"] for a in apps_list if a["cls"] == "Unproductive")
            app_day_obj["p"] = p_day
            app_day_obj["n"] = n_day
            app_day_obj["u"] = u_day
            
            p_min_sum += p_day
            n_min_sum += n_day
            u_min_sum += u_day
            
            for a in apps_list:
                aname = a["app"]
                if aname not in weekly_apps_map:
                    weekly_apps_map[aname] = {"app": aname, "durMin": 0, "cls": a["cls"]}
                weekly_apps_map[aname]["durMin"] += a["durMin"]

        weekly_apps_list = sorted(weekly_apps_map.values(), key=lambda x: x["durMin"], reverse=True)
        for wa in weekly_apps_list:
            wa["dur"] = format_min_to_hm(wa["durMin"])

        # Calculate Productivity Score
        total_p_u = p_min_sum + u_min_sum
        if total_p_u > 0:
            score = round((p_min_sum / total_p_u) * 100)
        elif total_work_min > 0:
            score = 95
        else:
            score = 0

        final_employees[emp_name] = {
            "name": emp_name,
            "days": days_list,
            "appDays": emp_data["appDays"],
            "weeklyApps": weekly_apps_list,
            "stats": {
                "totalWorkMin": total_work_min,
                "totalWorkHoursStr": format_min_to_hm(total_work_min),
                "totalIdleMin": total_idle_min,
                "totalIdleHoursStr": format_min_to_hm(total_idle_min),
                "daysWorked": days_worked_count,
                "score": score,
                "pMin": p_min_sum,
                "nMin": n_min_sum,
                "uMin": u_min_sum,
                "pHoursStr": format_min_to_hm(p_min_sum),
                "nHoursStr": format_min_to_hm(n_min_sum),
                "uHoursStr": format_min_to_hm(u_min_sum),
            }
        }

    return {
        "title": title,
        "period": period,
        "dates": header_dates,
        "employees": final_employees
    }


def fetch_workfolio_productivity(
    force_refresh: bool = False,
    start_date: str | None = None,
    end_date: str | None = None,
    viewer: dict | None = None,
) -> dict:
    """Live Workfolio API data, with the spreadsheet kept as a fallback.

    The weekly team table stays available to anyone who already has the
    productivity overview permission. Screenshot routes apply the tighter
    per-person check. `viewer` is accepted so callers can pass the current
    account without changing this team payload.
    """
    del viewer
    from services.workfolio_api import (
        WorkfolioApiError,
        api_configured,
        build_productivity,
        resolve_date_range,
    )

    start, end = resolve_date_range(start_date, end_date)
    if api_configured():
        try:
            return build_productivity(start, end, None, force_refresh=force_refresh)
        except WorkfolioApiError as exc:
            return _sheet_fallback(str(exc), start, end, force_refresh)
    return _sheet_fallback("", start, end, force_refresh)


def _sheet_fallback(api_error: str, start, end, force_refresh: bool) -> dict:
    sheet = dict(fetch_workfolio_sheet(force_refresh=force_refresh))
    if api_error:
        reason = (
            "Workfolio API data is unavailable (" + api_error + "). "
            "Showing the spreadsheet instead."
        )
    else:
        reason = (
            "Workfolio API token is not configured. Showing spreadsheet data "
            "until WORKFOLIO_API_TOKEN is set on the server."
        )
    period = sheet.get("period") or "the connected sheet"
    reason += f" The spreadsheet covers {period}, not the selected {start.isoformat()} to {end.isoformat()} range."
    sheet["source"] = "sheet"
    sheet["fallback_reason"] = reason
    sheet["requested_start"] = start.isoformat()
    sheet["requested_end"] = end.isoformat()
    sheet["date_filter_applied"] = False
    sheet["apps_status"] = "sheet"
    sheet["apps_notice"] = None
    return sheet
