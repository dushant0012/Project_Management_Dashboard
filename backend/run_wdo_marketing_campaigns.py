import os
os.environ['DB_PATH'] = 'backend/app.db'

import sys
import csv
import json
import requests
from collections import defaultdict
sys.path.append('backend')

from services.shopify_service import get_creds_with_valid_token

def main():
    print("Fetching WDO credentials...")
    try:
        creds = get_creds_with_valid_token("wdo")
        shop_domain = creds.get("shop_domain", "wholesaledressoutlet.myshopify.com")
        api_version = creds.get("api_version") or "2024-04"
        token = creds["access_token"]
    except Exception as e:
        print("Error getting WDO credentials:", e)
        return

    url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    page_size = 250
    orders_fetched = 0
    has_next = True
    cursor = None

    # Aggregator dictionary: { utm_campaign: { "revenue": float, "orders": int, "styles": set } }
    campaigns = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "styles": set()})
    
    total_scanned = 0
    total_email_orders = 0

    print("Fetching ALL historical orders from WDO Shopify (no limit)...")

    while has_next:
        query = """
        query($first: Int!, $after: String) {
          orders(first: $first, after: $after) {
            pageInfo {
              hasNextPage
              endCursor
            }
            edges {
              node {
                name
                createdAt
                totalPriceSet {
                  shopMoney {
                    amount
                  }
                }
                customerJourneySummary {
                  lastVisit {
                    utmParameters {
                      source
                      medium
                      campaign
                    }
                  }
                }
                lineItems(first: 50) {
                  edges {
                    node {
                      sku
                      quantity
                    }
                  }
                }
              }
            }
          }
        }
        """
        variables = {
            "first": page_size,
            "after": cursor
        }

        try:
            resp = requests.post(url, json={"query": query, "variables": variables}, headers=headers, timeout=20)
            if resp.status_code != 200:
                print(f"GraphQL request failed with status code {resp.status_code}: {resp.text}")
                break
                
            res_data = resp.json()
            if "errors" in res_data:
                print("GraphQL Errors:", json.dumps(res_data["errors"], indent=2))
                break

            orders_connection = res_data.get("data", {}).get("orders", {})
            edges = orders_connection.get("edges", [])
            
            if not edges:
                break

            for edge in edges:
                total_scanned += 1
                node = edge.get("node", {})
                
                # Check for marketing attribution
                journey = node.get("customerJourneySummary") or {}
                last_visit = journey.get("lastVisit") or {}
                utm = last_visit.get("utmParameters") or {}
                
                source = (utm.get("source") or "").lower()
                medium = (utm.get("medium") or "").lower()
                campaign = utm.get("campaign") or ""

                # Check if it was referred by email or klaviyo
                is_email = (
                    "email" in medium or 
                    "email" in source or 
                    "klaviyo" in source or 
                    "newsletter" in source
                )

                if is_email:
                    total_email_orders += 1
                    campaign_name = campaign if campaign else f"Email Campaign ({source.capitalize() or 'Unknown'})"
                    price = float(node.get("totalPriceSet", {}).get("shopMoney", {}).get("amount") or 0.0)
                    
                    # Accumulate revenue and order count
                    campaigns[campaign_name]["revenue"] += price
                    campaigns[campaign_name]["orders"] += 1
                    
                    # Get style codes from line items
                    line_items = node.get("lineItems", {}).get("edges", [])
                    for li in line_items:
                        sku = (li.get("node", {}).get("sku") or "").strip().upper()
                        if sku:
                            style = sku.split("-")[0] if "-" in sku else sku
                            campaigns[campaign_name]["styles"].add(style)

            orders_fetched += len(edges)
            print(f"  Scanned {orders_fetched} orders...")

            page_info = orders_connection.get("pageInfo", {})
            has_next = page_info.get("hasNextPage", False)
            cursor = page_info.get("endCursor")

        except Exception as e:
            print("Error during order fetch pagination:", e)
            break

    print(f"\nScan complete. Scanned {total_scanned} total orders. Found {total_email_orders} email-driven orders.")
    
    # Load Klaviyo Campaign Metadata from SQLite
    klaviyo_data = {}
    db_path = os.environ.get("DB_PATH", "backend/app.db")
    print(f"Loading Klaviyo campaign metrics from database: {db_path}...")
    try:
        import sqlite3
        conn = sqlite3.connect(db_path)
        cursor = conn.cursor()
        cursor.execute("""
            SELECT message_name, subject_line, message_type, date, open_rate_pct, click_rate_pct, delivered
            FROM klaviyo_message_performance
        """)
        for row in cursor.fetchall():
            name = row[0]
            if name:
                klaviyo_data[name.lower().strip()] = {
                    "subject": row[1] or "",
                    "channel": row[2] or "Email",
                    "date": row[3] or "",
                    "open_rate": row[4] or 0.0,
                    "click_rate": row[5] or 0.0,
                    "delivered": row[6] or 0,
                }
        conn.close()
        print(f"Successfully loaded {len(klaviyo_data)} Klaviyo message performance records.")
    except Exception as e:
        print("Warning: Could not load Klaviyo performance data from DB:", e)

    def find_klaviyo_match(campaign_name):
        if not campaign_name:
            return None
        name_lower = campaign_name.lower().strip()
        import re
        cleaned_name = re.sub(r'\s*\([a-z0-9]{6}\)$', '', name_lower)

        if cleaned_name in klaviyo_data:
            return klaviyo_data[cleaned_name]

        for k_name, k_val in klaviyo_data.items():
            if k_name in cleaned_name or cleaned_name in k_name:
                return k_val
        return None

    # Save results to CSV
    output_file = "wdo_messaging_engagement.csv"
    fallback_file = "wdo_messaging_engagement_new.csv"
    
    def write_to_csv(filename):
        with open(filename, "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.writer(f)
            writer.writerow([
                "Store",
                "Email Campaign Name",
                "Subject Line",
                "Channel",
                "Status",
                "Scheduled Date",
                "Open Rate",
                "Click Rate",
                "Conversion Rate",
                "Revenue Generated (Sales)",
                "Orders Driven",
                "Average Order Value (AOV)",
                "Top Purchased Styles"
            ])
            
            # Sort campaigns by revenue desc
            sorted_campaigns = sorted(campaigns.items(), key=lambda x: x[1]["revenue"], reverse=True)
            
            for name, data in sorted_campaigns:
                revenue = data["revenue"]
                orders = data["orders"]
                aov = revenue / orders if orders > 0 else 0.0
                styles_str = ", ".join(list(data["styles"])[:5]) # limit to top 5 styles
                
                # Match with Klaviyo metadata
                klaviyo_match = find_klaviyo_match(name)
                
                subject = "—"
                channel = "Email"
                status = "Draft"
                scheduled_date = "—"
                open_rate = "—"
                click_rate = "—"
                conversion_rate = "—"

                if klaviyo_match:
                    subject = klaviyo_match["subject"]
                    channel = klaviyo_match["channel"]
                    delivered = klaviyo_match["delivered"]
                    status = "Sent" if delivered > 0 else "Draft"
                    scheduled_date = klaviyo_match["date"]
                    open_rate = f"{klaviyo_match['open_rate']:.2f}%"
                    click_rate = f"{klaviyo_match['click_rate']:.2f}%"
                    
                    if delivered > 0:
                        conv = (orders / delivered) * 100
                        conversion_rate = f"{conv:.2f}%"
                else:
                    channel = "Shopify Email" if "shopify" in name.lower() or "shopify_cart" in name.lower() else "Email"

                writer.writerow([
                    "wdo",
                    name,
                    subject,
                    channel,
                    status,
                    scheduled_date,
                    open_rate,
                    click_rate,
                    conversion_rate,
                    f"${revenue:,.2f}",
                    orders,
                    f"${aov:,.2f}",
                    styles_str if styles_str else "—"
                ])

    try:
        write_to_csv(output_file)
        print(f"Successfully created '{output_file}'!")
    except PermissionError:
        print(f"Permission denied on '{output_file}' (open in Excel). Writing fallback '{fallback_file}'...")
        try:
            write_to_csv(fallback_file)
            print(f"Successfully created fallback '{fallback_file}'!")
        except Exception as e:
            print("Failed to write to fallback:", e)

if __name__ == "__main__":
    main()
