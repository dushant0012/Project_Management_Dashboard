"""Read-only deployment preflight; does not start the application or run a sync.

Usage: python -B scripts/check_customer_master_snapshot.py --db /path/to/app.db
Exit 0: integrity passed. Exit 2: unsafe database or missing customer table.
Only aggregate counts are printed; no customer contact data or tokens.
"""
from __future__ import annotations

import argparse
import json
import sqlite3
from pathlib import Path


def audit(path: Path) -> dict:
    conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA query_only=ON")
        check = conn.execute("PRAGMA quick_check(1)").fetchone()[0]
        if check != "ok":
            return {"integrity": "failed", "reason": check, "safe_to_migrate": False}
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(customer_master)")}
        if not columns:
            return {"integrity": "ok", "safe_to_migrate": False, "reason": "customer_master table is missing"}
        foreign_key_error = conn.execute("PRAGMA foreign_key_check").fetchone()
        if foreign_key_error:
            return {"integrity": "ok", "safe_to_migrate": False, "reason": "Existing foreign-key violations"}
        migrated = {"source_customer_id", "registered_at", "order_metrics_status"} <= columns
        metrics = """, SUM(source_customer_id IS NOT NULL) AS identified,
            SUM(registered_at IS NOT NULL) AS registered,
            SUM(order_metrics_status='partial') AS incomplete,
            SUM(source_active=0) AS archived""" if migrated else ""
        stores = [dict(row) for row in conn.execute(f"""SELECT store, COUNT(*) AS rows,
            MIN(synced_at) AS oldest_profile_sync, MAX(synced_at) AS newest_profile_sync
            {metrics} FROM customer_master GROUP BY store ORDER BY store""")]
        return {"integrity": "ok", "safe_to_migrate": True, "snapshot_schema_present": migrated, "stores": stores}
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path)
    args = parser.parse_args()
    try:
        result = audit(args.db)
    except (OSError, sqlite3.Error) as exc:
        result = {"integrity": "failed", "safe_to_migrate": False, "reason": str(exc)}
    print(json.dumps(result, indent=2))
    return 0 if result["safe_to_migrate"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
