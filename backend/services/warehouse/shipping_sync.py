"""
Shipping & Carrier performance synchronization service.
Pulls shipping daily totals and carrier performance from Google Sheets.
"""
from config import settings
from database import get_db
from services.sheets import read_sheet_as_dicts, parse_num, parse_int

SPREADSHEET_ID = settings.SHIPPING_SHEET_ID


def sync_shipping() -> dict:
    """Pull Shipping worksheets and upsert them to SQLite."""
    counts = {
        "daily_totals": 0,
        "carrier_performance": 0,
    }

    # 1. Sync shipping daily totals
    _, daily_rows = read_sheet_as_dicts(SPREADSHEET_ID, "shipping_daily_totals")
    if daily_rows:
        with get_db() as conn:
            for r in daily_rows:
                date = (r.get("Date") or "").strip()
                if not date:
                    continue
                conn.execute("""
                    INSERT INTO shipping_daily_totals
                        (date, total_packages_shipped, total_label_cost, avg_cost_per_package, total_weight_lbs, avg_order_to_ship_hours)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(date) DO UPDATE SET
                        total_packages_shipped=excluded.total_packages_shipped,
                        total_label_cost=excluded.total_label_cost,
                        avg_cost_per_package=excluded.avg_cost_per_package,
                        total_weight_lbs=excluded.total_weight_lbs,
                        avg_order_to_ship_hours=excluded.avg_order_to_ship_hours
                """, (
                    date,
                    parse_int(r.get("Total Packages Shipped")),
                    parse_num(r.get("Total Label Cost")),
                    parse_num(r.get("Avg Cost Per Package")),
                    parse_num(r.get("Total Weight (lbs)")),
                    parse_num(r.get("Avg Order-to-Ship Hours"))
                ))
                counts["daily_totals"] += 1

    # 2. Sync carrier performance
    _, carrier_rows = read_sheet_as_dicts(SPREADSHEET_ID, "shipping_carrier_performance")
    if carrier_rows:
        with get_db() as conn:
            for r in carrier_rows:
                date = (r.get("Date") or "").strip()
                carrier = (r.get("Carrier") or "").strip()
                srv_level = (r.get("Service Level") or "").strip()
                if not date or not carrier or not srv_level:
                    continue
                conn.execute("""
                    INSERT INTO shipping_carrier_performance
                        (date, carrier, service_level, package_count, total_spend, avg_cost_per_service, top_destination_state)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(date, carrier, service_level) DO UPDATE SET
                        package_count=excluded.package_count,
                        total_spend=excluded.total_spend,
                        avg_cost_per_service=excluded.avg_cost_per_service,
                        top_destination_state=excluded.top_destination_state
                """, (
                    date,
                    carrier,
                    srv_level,
                    parse_int(r.get("Package Count")),
                    parse_num(r.get("Total Spend")),
                    parse_num(r.get("Avg Cost Per Service")),
                    (r.get("Top Destination State") or "").strip()
                ))
                counts["carrier_performance"] += 1

    return counts
