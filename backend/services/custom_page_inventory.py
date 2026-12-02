"""Inventory presentation metadata and the optional native inventory source."""
from datetime import date
import json
import re

INVENTORY_HEADERS = ["Style", "What changed", "Requested by", "Variant quantities", "Net change", "Operation", "Store / location", "Result", "Batch ID", "Recorded date"]


def recorded_inventory_rows(conn):
    from services.inventory_history import ensure_schema
    ensure_schema(conn)
    records = []
    for saved in conn.execute("SELECT payload_json FROM inventory_history_groups ORDER BY recorded_date DESC, style, id"):
        group = json.loads(saved[0])
        records.append({
            "_row_id": group["id"],
            "Style": group["style"],
            "What changed": "; ".join(group["reasons"]),
            "Requested by": ", ".join(group["requested_by"]),
            "Variant quantities": str(group["variant_count"]),
            "Net change": str(group["net_diff"]) if group["net_diff"] is not None else "",
            "Operation": ", ".join(group["operations"]),
            "Store / location": "; ".join(group.get("store_locations", [])),
            "Result": ", ".join(group.get("results", [])),
            "Batch ID": ", ".join(group.get("batch_ids", [])),
            "Recorded date": group["recorded_date"] or group["recorded_date_raw"],
        })
    return list(INVENTORY_HEADERS), records


def inventory_summary(headers, rows):
    """Describe the selected source's filtered records, before pagination."""
    by_key = {re.sub(r"[^a-z0-9]", "", header.lower()): header for header in headers}
    style = next((by_key[key] for key in ("style", "stylenumber", "styleid", "sku") if key in by_key), None)
    recorded = next((by_key[key] for key in ("recordeddate", "updatedate", "date", "createdat") if key in by_key), None)
    dates = []
    styles = set()
    for row in rows:
        style_value = str(row.get(style, "")).strip() if style else ""
        if style_value:
            styles.add(style_value.split("-", 1)[0] if style == by_key.get("sku") else style_value)
        if recorded:
            try:
                dates.append(date.fromisoformat(str(row.get(recorded, ""))[:10]).isoformat())
            except ValueError:
                pass
    return {
        "records": len(rows),
        "styles": len(styles) if style else None,
        "latest_recorded_date": max(dates) if dates else None,
    }
