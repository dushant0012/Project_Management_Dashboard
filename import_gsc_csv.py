import csv
import json
import sqlite3
import os
import sys
from datetime import datetime, timezone

def get_verdict_and_fetch_state(status):
    status_lower = status.lower()
    fetch_state = "SUCCESSFUL"
    verdict = "NEUTRAL"
    
    if "indexed" in status_lower:
        verdict = "PASS"
    elif "unknown" in status_lower:
        verdict = "FAIL"
    elif "noindex" in status_lower:
        verdict = "FAIL"
    elif "404" in status_lower:
        verdict = "FAIL"
        fetch_state = "NOT_FOUND"
    elif "blocked" in status_lower:
        verdict = "FAIL"
        fetch_state = "BLOCKED_BY_ROBOTSTXT"
        
    return verdict, fetch_state

def import_csv(csv_path, db_path):
    if not os.path.exists(csv_path):
        print(f"[-] CSV file not found: {csv_path}")
        return False
        
    if not os.path.exists(db_path):
        print(f"[-] SQLite database not found: {db_path}")
        return False
        
    print(f"[*] Reading {csv_path}...")
    
    rows_to_insert = []
    with open(csv_path, mode="r", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for i, row in enumerate(reader, 1):
            url = row.get("URL") or row.get("url")
            site_url = row.get("Site URL") or row.get("site_url") or "sc-domain:thedressoutlet.com"
            status = row.get("Inspection Status") or row.get("inspection_status") or ""
            fetched_at = row.get("Fetched At") or row.get("fetched_at") or datetime.now(timezone.utc).isoformat()
            
            if not url:
                print(f"[!] Warning: Row {i} has no URL. Skipping.")
                continue
                
            verdict, fetch_state = get_verdict_and_fetch_state(status)
            
            # Construct raw inspectionResult JSON structure expected by backend
            result_dict = {
                "indexStatusResult": {
                    "verdict": verdict,
                    "coverageState": status,
                    "pageFetchState": fetch_state,
                    "googleCanonical": url,
                    "userCanonical": url,
                    "robotsTxtState": "ALLOWED" if "blocked" not in status.lower() else "DISALLOWED"
                },
                "richResultsResult": {}
            }
            
            rows_to_insert.append((
                url,
                site_url,
                json.dumps(result_dict),
                fetched_at
            ))
            
    print(f"[*] Parsed {len(rows_to_insert)} rows from CSV.")
    
    print(f"[*] Connecting to database: {db_path}...")
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()
    
    # Recreate the table with the correct schema
    print("[*] Recreating table gsc_url_inspections with the correct schema...")
    cursor.execute("DROP TABLE IF EXISTS gsc_url_inspections")
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS gsc_url_inspections (
        url             TEXT NOT NULL,
        site_url        TEXT NOT NULL DEFAULT 'sc-domain:thedressoutlet.com',
        result_json     TEXT NOT NULL,
        fetched_at      TEXT NOT NULL,
        PRIMARY KEY (url, site_url)
    )
    """)
    
    # Clear existing rows to avoid stale data
    print("[*] Clearing existing inspections from gsc_url_inspections...")
    cursor.execute("DELETE FROM gsc_url_inspections")
    
    # Insert new rows
    print("[*] Inserting parsed rows...")
    cursor.executemany(
        "INSERT INTO gsc_url_inspections (url, site_url, result_json, fetched_at) VALUES (?, ?, ?, ?)",
        rows_to_insert
    )
    
    conn.commit()
    
    # Verify count
    cursor.execute("SELECT COUNT(*) FROM gsc_url_inspections")
    count = cursor.fetchone()[0]
    conn.close()
    
    print(f"[+] Success! Imported {count} rows into gsc_url_inspections.")
    return True

if __name__ == "__main__":
    # Allow custom path overrides from CLI arguments
    # Usage: python import_gsc_csv.py [path_to_csv] [path_to_db]
    csv_file = sys.argv[1] if len(sys.argv) > 1 else "../gsc_url_inspections.csv"
    db_file = sys.argv[2] if len(sys.argv) > 2 else "backend/app.db"
    
    import_csv(csv_file, db_file)
