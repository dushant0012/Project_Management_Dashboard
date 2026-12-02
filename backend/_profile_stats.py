import sqlite3
import time

conn = sqlite3.connect("file:data.db?mode=ro", uri=True, timeout=30)
conn.execute("PRAGMA query_only=ON")


def timed(label, sql):
    start = time.perf_counter()
    row = conn.execute(sql).fetchone()
    print(f"{time.perf_counter() - start:.3f}s {label} -> {row[0] if row else None}")


timed("count", "SELECT COUNT(*) FROM dashboard")
timed("sum views", "SELECT COALESCE(SUM(pageviews_30d), 0) FROM dashboard")
timed("sum sold", "SELECT COALESCE(SUM(units_sold_30d), 0) FROM dashboard")
timed("vendors", "SELECT COUNT(*) FROM (SELECT TRIM(vendor) FROM dashboard WHERE vendor IS NOT NULL AND TRIM(vendor) != '' GROUP BY UPPER(TRIM(vendor)))")
timed("top", "SELECT style FROM dashboard WHERE units_sold_30d IS NOT NULL ORDER BY units_sold_30d DESC LIMIT 5")
print("page_count", conn.execute("PRAGMA page_count").fetchone()[0], "page_size", conn.execute("PRAGMA page_size").fetchone()[0])
