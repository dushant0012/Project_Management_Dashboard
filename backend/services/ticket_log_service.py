import re
from typing import Any
from config import settings
from services.sheets import read_sheet_cached

def get_ticket_log_data() -> dict[str, Any]:
    url = settings.CS_TICKET_LOG_SHEET_URL
    match = re.search(r"/d/([a-zA-Z0-9-_]+)", url)
    if not match:
        return {"headers": [], "rows": [], "error": "Invalid sheet URL"}
    
    sheet_id = match.group(1)
    
    try:
        raw = read_sheet_cached(sheet_id, "Ticket Log", ttl=300) # 5 minutes cache
        if not raw or len(raw) < 2:
            return {"headers": [], "rows": []}
            
        headers = raw[0]
        rows = []
        for row in raw[1:]:
            d = {}
            for i, h in enumerate(headers):
                d[h] = row[i] if i < len(row) else ""
            rows.append(d)
            
        return {"headers": headers, "rows": rows}
    except Exception as e:
        return {"headers": [], "rows": [], "error": str(e)}
