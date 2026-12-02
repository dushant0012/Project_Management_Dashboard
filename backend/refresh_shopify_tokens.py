import os
import sys
import sqlite3
import argparse
import requests
from datetime import datetime

# Ensure backend directory is in the path
backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from config import settings

def get_db_connection():
    # Connect to app.db where store_credentials table resides
    conn = sqlite3.connect(settings.DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def add_store(store_name, shop_domain, client_id, client_secret, api_version="2024-04"):
    # Ensure domain format is correct
    if not shop_domain.endswith(".myshopify.com") and not "." in shop_domain:
        shop_domain = f"{shop_domain}.myshopify.com"
        
    conn = get_db_connection()
    try:
        conn.execute("""
            INSERT OR REPLACE INTO store_credentials 
            (store_name, shop_name, shop_domain, client_id, client_secret, api_version, last_checked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (store_name, store_name, shop_domain, client_id, client_secret, api_version, datetime.utcnow().isoformat()))
        conn.commit()
        print(f"✅ Store '{store_name}' registered successfully in credentials table.")
    except Exception as e:
        print(f"❌ Failed to register store: {e}")
    finally:
        conn.close()

def list_stores():
    conn = get_db_connection()
    try:
        rows = conn.execute("SELECT store_name, shop_domain, access_token, last_checked_at, last_error FROM store_credentials").fetchall()
        if not rows:
            print("No stores registered in database.")
            return
        print(f"{'Store':<10} | {'Shop Domain':<30} | {'Token Status':<15} | {'Last Checked'}")
        print("-" * 80)
        for r in rows:
            token_status = "Valid" if r["access_token"] else "Missing"
            if r["last_error"]:
                token_status = "Error"
            print(f"{r['store_name']:<10} | {r['shop_domain']:<30} | {token_status:<15} | {r['last_checked_at']}")
    except Exception as e:
        print(f"❌ Failed to list stores: {e}")
    finally:
        conn.close()

def check_and_refresh_token(store) -> bool:
    store_name = store["store_name"]
    shop_domain = store["shop_domain"]
    client_id = store["client_id"]
    client_secret = store["client_secret"]
    api_version = store["api_version"] or "2024-04"
    current_token = store["access_token"]

    headers = {"X-Shopify-Access-Token": current_token, "Content-Type": "application/json"}
    url = f"https://{shop_domain}/admin/api/{api_version}/shop.json"

    is_valid = False
    if current_token:
        try:
            resp = requests.get(url, headers=headers, timeout=10)
            if resp.status_code == 200:
                is_valid = True
        except Exception:
            pass

    if is_valid:
        print(f"ℹ️ Store '{store_name}' token is still valid. Skipping refresh.")
        # Update last_checked_at timestamp
        conn = get_db_connection()
        try:
            conn.execute(
                "UPDATE store_credentials SET last_checked_at = ? WHERE lower(store_name) = lower(?)",
                (datetime.utcnow().isoformat(), store_name)
            )
            conn.commit()
        except Exception:
            pass
        finally:
            conn.close()
        return True

    # Refresh token via Client Credentials flow
    print(f"🔄 Token for '{store_name}' is missing or expired. Requesting a new token...")
    oauth_url = f"https://{shop_domain}/admin/oauth/access_token"
    payload = {
        "client_id": client_id,
        "client_secret": client_secret,
        "grant_type": "client_credentials"
    }

    try:
        resp = requests.post(oauth_url, json=payload, timeout=15)
        if resp.status_code == 200:
            new_token = resp.json().get("access_token")
            if new_token:
                conn = get_db_connection()
                try:
                    conn.execute("""
                        UPDATE store_credentials 
                        SET access_token = ?, last_checked_at = ?, last_error = NULL
                        WHERE lower(store_name) = lower(?)
                    """, (new_token, datetime.utcnow().isoformat(), store_name))
                    conn.commit()
                    print(f"✅ Token for store '{store_name}' refreshed and updated successfully.")
                    return True
                except Exception as db_err:
                    print(f"❌ Failed to save new token to database for '{store_name}': {db_err}")
                finally:
                    conn.close()
            else:
                print(f"❌ OAuth response for '{store_name}' did not contain an access_token.")
        else:
            error_msg = f"HTTP {resp.status_code}: {resp.text}"
            print(f"❌ Failed to fetch token for '{store_name}': {error_msg}")
            # Log error
            conn = get_db_connection()
            try:
                conn.execute(
                    "UPDATE store_credentials SET last_error = ?, last_checked_at = ? WHERE lower(store_name) = lower(?)",
                    (error_msg, datetime.utcnow().isoformat(), store_name)
                )
                conn.commit()
            except Exception:
                pass
            finally:
                conn.close()
    except Exception as e:
        print(f"❌ Exception occurred while refreshing token for '{store_name}': {e}")
        
    return False

def run_all_refreshes():
    conn = get_db_connection()
    try:
        stores = conn.execute("SELECT * FROM store_credentials").fetchall()
    except Exception as e:
        print(f"❌ Failed to fetch stores from DB: {e}")
        return
    finally:
        conn.close()

    if not stores:
        print("No stores registered. Please register a store using the --add command first.")
        print("Example:")
        print("  python refresh_shopify_tokens.py --add tdo thedressoutlet.myshopify.com CLIENT_ID CLIENT_SECRET")
        return

    success_count = 0
    for s in stores:
        if check_and_refresh_token(s):
            success_count += 1

    print(f"\n🔄 Refresh complete. Successfully validated/refreshed {success_count} of {len(stores)} store tokens.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Shopify Store Token Manager")
    parser.add_argument("--add", nargs=4, metavar=("STORE_NAME", "SHOP_DOMAIN", "CLIENT_ID", "CLIENT_SECRET"),
                        help="Add or update a store's credentials in app.db")
    parser.add_argument("--list", action="store_true", help="List all registered stores and their token statuses")
    parser.add_argument("--run", action="store_true", help="Validate and refresh tokens for all stores")
    
    args = parser.parse_args()

    if args.add:
        add_store(args.add[0], args.add[1], args.add[2], args.add[3])
    elif args.list:
        list_stores()
    elif args.run:
        run_all_refreshes()
    else:
        # Default behavior: run all refreshes
        run_all_refreshes()
