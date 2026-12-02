"""Inclusive ranges using the same cached stock/prices as the product table."""
import math

from fastapi import HTTPException


def validate_ranges(ranges):
    for name, (minimum, maximum) in ranges.items():
        for value in (minimum, maximum):
            if value is None:
                continue
            if not math.isfinite(value) or (name != "stock" and value < 0):
                raise HTTPException(400, f"Invalid {name} range")
            if name == "stock" and value != int(value):
                raise HTTPException(400, "Stock bounds must be whole numbers")
        if minimum is not None and maximum is not None and minimum > maximum:
            raise HTTPException(400, f"{name}: From must not exceed To")


def matches_ranges(row, summaries, ranges):
    def value(store, field):
        cached = summaries.get((str(row[f"{store}_product_id"]), store), {}).get(field)
        raw = cached if cached is not None else row["total_inventory" if field == "inventory" else f"{store}_price"]
        try:
            number = float(raw) if raw is not None else (0 if field == "inventory" else None)
            return number if number is not None and math.isfinite(number) else None
        except (TypeError, ValueError):
            return None

    # WDO/KOS have priority; IM is used only when neither has a price.
    wholesale = [price for store in ("wdo", "kos") if (price := value(store, "price")) is not None and price > 0]
    im = value("im", "price")
    values = {
        "stock": value("tdo", "inventory"),
        "retail": value("tdo", "price"),
        "wholesale": min(wholesale) if wholesale else (im if im is not None and im > 0 else None),
    }
    for name, (minimum, maximum) in ranges.items():
        if minimum is None and maximum is None:
            continue
        number = values[name]
        if number is None or (minimum is not None and number < minimum) or (maximum is not None and number > maximum):
            return False
    return True


def filter_dashboard_ranges(conn, rows, ranges):
    ids = sorted({str(row[f"{store}_product_id"]) for row in rows for store in ("tdo", "wdo", "kos", "im") if row[f"{store}_product_id"]})
    summaries = {}
    for start in range(0, len(ids), 400):
        batch = ids[start:start + 400]
        placeholders = ",".join("?" for _ in batch)
        for row in conn.execute(f"""
            SELECT product_id, LOWER(store_name) AS store,
                   MIN(CASE WHEN price IS NOT NULL AND TRIM(price) != '' AND CAST(price AS REAL) > 0 THEN CAST(price AS REAL) END) AS price,
                   SUM(COALESCE(inventory_quantity, 0)) AS inventory
              FROM product_variants
             WHERE product_id IN ({placeholders}) AND LOWER(store_name) IN ('tdo', 'wdo', 'kos', 'im')
             GROUP BY product_id, LOWER(store_name)
        """, batch).fetchall():
            summaries[(str(row["product_id"]), row["store"])] = dict(row)
    return [row for row in rows if matches_ranges(row, summaries, ranges)]
