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
    store_code = "im"
    print(f"Fetching credentials for store '{store_code}'...")
    try:
        creds = get_creds_with_valid_token(store_code)
        shop_domain = creds.get("shop_domain", "immediateapparel.myshopify.com")
        api_version = creds.get("api_version") or "2024-04"
        token = creds["access_token"]
    except Exception as e:
        print(f"Error getting credentials for '{store_code}':", e)
        return

    url = f"https://{shop_domain}/admin/api/{api_version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}

    page_size = 250
    orders_fetched = 0
    has_next = True
    cursor = None

    # Aggregator: { utm_campaign: { "revenue": float, "orders": int, "styles": set } }
    campaigns = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "styles": set()})
    
    total_scanned = 0
    total_email_orders = 0

    print(f"Fetching ALL historical orders from '{store_code}' Shopify (no limit)...")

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
                
                journey = node.get("customerJourneySummary") or {}
                last_visit = journey.get("lastVisit") or {}
                utm = last_visit.get("utmParameters") or {}
                
                source = (utm.get("source") or "").lower()
                medium = (utm.get("medium") or "").lower()
                campaign = utm.get("campaign") or ""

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
                    
                    campaigns[campaign_name]["revenue"] += price
                    campaigns[campaign_name]["orders"] += 1
                    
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

    print(f"\nScan complete. Scanned {total_scanned} total orders for '{store_code}'. Found {total_email_orders} email-driven orders.")
    
    output_file = f"{store_code}_messaging_engagement.csv"
    fallback_file = f"{store_code}_messaging_engagement_new.csv"
    
    def write_to_csv(filename):
        with open(filename, "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.writer(f)
            writer.writerow([
                "Store", "Email Campaign Name", "Revenue Generated", 
                "Orders Driven", "Average Order Value (AOV)", "Top Purchased Styles"
            ])
            
            sorted_campaigns = sorted(campaigns.items(), key=lambda x: x[1]["revenue"], reverse=True)
            
            for name, data in sorted_campaigns:
                revenue = data["revenue"]
                orders = data["orders"]
                aov = revenue / orders if orders > 0 else 0.0
                styles_str = ", ".join(list(data["styles"])[:5])
                
                writer.writerow([
                    store_code,
                    name,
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
