"""Copy the saved dashboard into product_cache from a worker thread."""
import sqlite3
from pathlib import Path

from config import settings


def sync_product_cache() -> int:
    """Keep the existing field mapping and 200-row commit boundaries."""
    from database import get_db

    data_path = settings.DATA_DB_PATH
    if not Path(data_path).exists():
        print(f"[ProductSync] data.db not found at {data_path} - skipping")
        return 0

    data_conn = sqlite3.connect(data_path)
    try:
        data_conn.row_factory = sqlite3.Row
        has_dashboard = data_conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='dashboard'"
        ).fetchone()
        if not has_dashboard:
            print("[ProductSync] dashboard table not found in data.db - skipping")
            return 0
        rows = data_conn.execute("SELECT * FROM dashboard").fetchall()
    finally:
        data_conn.close()
    print(f"[ProductSync] Read {len(rows)} rows from data.db dashboard")

    synced = 0
    for offset in range(0, len(rows), 200):
        with get_db(write=True) as conn:
            for row in rows[offset:offset + 200]:
                style = row["style"]
                if not style:
                    continue
                admin_link = (row["tdo_admin_link"] or row["wdo_admin_link"] or
                              row["kos_admin_link"] or row["im_admin_link"] or "")
                product_url = (row["tdo_store_link"] or row["wdo_store_link"] or
                               row["kos_store_link"] or row["im_store_link"] or "")
                conn.execute("""
                    INSERT INTO product_cache
                        (style_number, product_url, admin_link, vendor,
                         page_views_90d, units_sold_90d, cached_at)
                    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
                    ON CONFLICT(style_number) DO UPDATE SET
                        product_url=excluded.product_url,
                        admin_link=excluded.admin_link,
                        vendor=excluded.vendor,
                        page_views_90d=excluded.page_views_90d,
                        units_sold_90d=excluded.units_sold_90d,
                        cached_at=datetime('now')
                """, (
                    style,
                    product_url,
                    admin_link,
                    row["vendor"] or "",
                    row["pageviews_90d"] or 0,
                    row["units_sold_90d"] or 0,
                ))
                synced += 1
    return synced
