import os
import sqlite3
import sys
import time
import json
import csv
import requests

# Add backend to path for services import
sys.path.append("backend")
os.environ["DB_PATH"] = "backend/app.db"

from config import settings

def safe_float(val):
    if val is None or val == "":
        return 0.0
    if isinstance(val, (int, float)):
        return float(val)
    val_str = str(val).strip()
    if val_str.startswith("{"):
        try:
            data = json.loads(val_str)
            return float(data.get("value", 0.0))
        except Exception:
            pass
    try:
        return float(val_str)
    except ValueError:
        return 0.0

def safe_int(val):
    if val is None or val == "":
        return 0
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        return int(val)
    val_str = str(val).strip()
    if val_str.startswith("{"):
        try:
            data = json.loads(val_str)
            return int(float(data.get("value", 0)))
        except Exception:
            pass
    try:
        return int(float(val_str))
    except ValueError:
        return 0

def start_bulk_operation(gql_url, headers):
    # GraphQL query for bulk operations, querying only Reviews.io metafields.
    query = """
    mutation {
      bulkOperationRunQuery(
        query: \"\"\"
        {
          products {
            edges {
              node {
                id
                title
                handle
                vendor
                variants(first: 1) {
                  edges {
                    node {
                      id
                      sku
                    }
                  }
                }
                reviewscouk_mfs: metafields(namespace: "reviewscouk") {
                  edges {
                    node {
                      namespace
                      key
                      value
                    }
                  }
                }
              }
            }
          }
        }
        \"\"\"
      ) {
        bulkOperation {
          id
          status
        }
        userErrors {
          field
          message
        }
      }
    }
    """
    resp = requests.post(gql_url, json={"query": query}, headers=headers, timeout=30)
    if resp.status_code != 200:
        print(f"Error starting bulk query: HTTP {resp.status_code}", resp.text)
        sys.exit(1)
    
    data = resp.json()
    errors = data.get("data", {}).get("bulkOperationRunQuery", {}).get("userErrors", [])
    if errors:
        print("Bulk Operation start errors:", errors)
        sys.exit(1)
        
    op = data.get("data", {}).get("bulkOperationRunQuery", {}).get("bulkOperation", {})
    return op.get("id")

def poll_bulk_operation(gql_url, headers, op_id):
    query = """
    query {
      currentBulkOperation {
        id
        status
        errorCode
        createdAt
        url
      }
    }
    """
    print("Polling bulk operation...")
    while True:
        resp = requests.post(gql_url, json={"query": query}, headers=headers, timeout=20)
        if resp.status_code == 200:
            op_data = resp.json().get("data", {}).get("currentBulkOperation", {})
            status = op_data.get("status")
            print(f"  Status: {status}")
            if status == "COMPLETED":
                return op_data.get("url")
            elif status in ["FAILED", "CANCELED"]:
                print(f"Bulk operation failed or canceled with code: {op_data.get('errorCode')}")
                sys.exit(1)
        time.sleep(10)

def style_from_sku(sku):
    sku = (sku or "").strip()
    if not sku:
        return ""
    return sku.split("-", 1)[0].strip()

def get_creds_from_app_db(store_name):
    conn = sqlite3.connect(settings.DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute(
            """
            SELECT shop_domain, api_version, access_token
            FROM store_credentials
            WHERE lower(store_name) = lower(?)
            """,
            (store_name,),
        ).fetchone()
    finally:
        conn.close()

    if not row:
        raise ValueError(f"Store not found in app.db store_credentials: {store_name}")

    creds = dict(row)
    if not creds.get("access_token"):
        raise ValueError(f"Missing access_token in app.db store_credentials for: {store_name}")
    if not creds.get("shop_domain"):
        raise ValueError(f"Missing shop_domain in app.db store_credentials for: {store_name}")

    return creds

def main():
    print("Obtaining TDO credentials...")
    try:
        creds = get_creds_from_app_db("tdo")
        domain = creds["shop_domain"]
        version = creds.get("api_version") or "2024-04"
        token = creds["access_token"]
    except Exception as e:
        print("Failed to load TDO credentials:", e)
        sys.exit(1)

    gql_url = f"https://{domain}/admin/api/{version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    print("Starting Shopify bulk operation for Reviews.io zero-rating products...")
    op_id = start_bulk_operation(gql_url, headers)
    print(f"Bulk Operation ID: {op_id}")

    jsonl_url = poll_bulk_operation(gql_url, headers, op_id)
    if not jsonl_url:
        print("Error: No download URL returned.")
        sys.exit(1)

    print("Downloading results JSONL file...")
    resp = requests.get(jsonl_url, timeout=60)
    if resp.status_code != 200:
        print(f"Error downloading JSONL file: HTTP {resp.status_code}")
        sys.exit(1)

    print("Parsing Reviews.io metafields...")
    products = {}

    for line in resp.text.splitlines():
        if not line.strip():
            continue

        node = json.loads(line)
        node_id = node.get("id", "")

        if "gid://shopify/Product/" in node_id:
            pid = node_id.split("/")[-1]
            products[pid] = {
                "handle": node.get("handle", ""),
                "vendor": node.get("vendor", ""),
                "style": "",
                "mfs": {},
            }
        elif "__parentId" in node:
            parent_id = node["__parentId"]
            pid = parent_id.split("/")[-1]

            if pid not in products:
                continue

            if "gid://shopify/ProductVariant/" in node_id:
                if not products[pid]["style"]:
                    products[pid]["style"] = style_from_sku(node.get("sku", ""))
            else:
                ns = node.get("namespace", "")
                key = node.get("key", "")
                products[pid]["mfs"][f"{ns}.{key}"] = node.get("value", "")

    print(f"Processed {len(products)} products. Finding zero ratings...")

    zero_rating_products = []
    for product in products.values():
        mfs = product["mfs"]
        rating_count = safe_int(mfs.get("reviewscouk.total", 0))
        rating = safe_float(mfs.get("reviewscouk.rating", 0.0))

        if rating_count != 0 and rating != 0.0:
            continue

        zero_rating_products.append(
            {
                "Style": product["style"] or product["handle"],
                "Vendor": product["vendor"],
                "Handle": product["handle"],
                "Product Link": f"https://{domain}/products/{product['handle']}",
                "Rating": f"{rating:.2f}",
                "Rating Count": rating_count,
            }
        )

    zero_rating_products.sort(key=lambda row: (row["Vendor"], row["Style"], row["Handle"]))

    output_file = "tdo_zero_rating_products.csv"
    fieldnames = ["Style", "Vendor", "Handle", "Product Link", "Rating", "Rating Count"]
    with open(output_file, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(zero_rating_products)

    print("Export Complete:")
    print(f"  - Products checked: {len(products)}")
    print(f"  - Zero-rating products: {len(zero_rating_products)}")
    print(f"  - Output file: {output_file}")


if __name__ == "__main__":
    main()

