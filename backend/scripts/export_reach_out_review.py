"""Export unresolved history for one-time account reconciliation; never writes to the database.

Run after application startup: python -B scripts/export_reach_out_review.py --db app.db --output /private/review.json
The report contains customer contact details; keep it private.
"""
import argparse
import json
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.customer_identity import name_key, register_sqlite_functions


def build_report(conn):
    register_sqlite_functions(conn)
    conn.execute("BEGIN")
    entries = [dict(row) for row in conn.execute("""WITH assigned AS MATERIALIZED (
            SELECT DISTINCT reach_out_id FROM customer_reach_out_targets
        ) SELECT ro.* FROM customer_reach_outs ro LEFT JOIN assigned a ON a.reach_out_id=ro.id
        WHERE a.reach_out_id IS NULL ORDER BY ro.customer_key, julianday(ro.occurred_at), ro.id""")]
    names = {name_key(row["customer_key"]) for row in entries}
    accounts = {}
    for row in conn.execute("""SELECT id, store, source_customer_id, customer_name,
            COALESCE(NULLIF(TRIM(customer_email_override), ''), customer_email) AS customer_email,
            COALESCE(NULLIF(TRIM(customer_phone_override), ''), customer_phone) AS customer_phone,
            COALESCE(NULLIF(TRIM(customer_company_override), ''), customer_company) AS customer_company
            FROM customer_master ORDER BY store, id"""):
        key = name_key(row["customer_name"])
        if key in names:
            accounts.setdefault(key, []).append(dict(row))
    groups = {}
    for row in entries:
        key = name_key(row["customer_key"])
        group = groups.setdefault(key, {"customer_name": row["customer_key"],
                                       "candidate_accounts": accounts.get(key, []), "entries": []})
        group["entries"].append(row)
    total = conn.execute("SELECT COUNT(*) FROM customer_reach_outs").fetchone()[0]
    return {"total_entries": total, "confirmed_entries": total - len(entries), "unresolved_entries": len(entries),
            "instruction": "Confirm the original recipient and store with the sender or source message. Names, dates and candidate accounts alone are not proof.",
            "customers": list(groups.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    with sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True, timeout=10) as conn:
        conn.row_factory = sqlite3.Row
        result = build_report(conn)
    payload = json.dumps(result, indent=2, ensure_ascii=False)
    if args.output:
        args.output.write_text(payload, encoding="utf-8")
        print(json.dumps({key: result[key] for key in ("total_entries", "confirmed_entries", "unresolved_entries")}))
    else:
        print(payload)


if __name__ == "__main__":
    main()
