from __future__ import annotations

import argparse
import sqlite3

import requests

from config import settings
from services.shopify_service import get_creds_with_valid_token
from services.customer_master_service import repair_missing_customer_order_metrics


def print_samples(limit: int) -> None:
    sql = """
        SELECT id, store, customer_name, customer_email, customer_phone,
               total_spend_365d, frequency, last_order_date
          FROM customer_master
         WHERE (COALESCE(total_spend_365d, 0) > 0 OR COALESCE(shopify_revenue_generated, 0) > 0)
           AND (
                shopify_top_orders IS NULL
                OR trim(shopify_top_orders) = ''
                OR trim(shopify_top_orders) = '[]'
                OR shopify_top_order_name IS NULL
                OR trim(shopify_top_order_name) = ''
           )
         ORDER BY total_spend_365d DESC NULLS LAST
         LIMIT ?
    """
    with sqlite3.connect(settings.DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(sql, (limit,)).fetchall()
    for row in rows:
        print(dict(row))


def main() -> None:
    parser = argparse.ArgumentParser(description="Repair missing Customer Master top-order/revenue graph JSON.")
    parser.add_argument("--run", action="store_true", help="Perform the update. Default is dry-run.")
    parser.add_argument("--samples", type=int, default=0, help="Print sample candidate rows.")
    parser.add_argument("--debug-email", default="", help="Check Shopify customer/order counts for one email.")
    parser.add_argument("--scopes", action="store_true", help="Print Shopify access scopes for the selected store.")
    parser.add_argument("--limit", type=int, default=None, help="Optional max candidates.")
    parser.add_argument("--store", default="", help="Optional store or comma-separated stores.")
    args = parser.parse_args()

    if args.samples:
        print_samples(args.samples)
        return
    if args.scopes:
        store_key = "im" if (args.store or "IA").strip().upper() == "IA" else (args.store or "IA").strip().lower()
        creds = get_creds_with_valid_token(store_key)
        url = f"https://{creds['shop_domain']}/admin/oauth/access_scopes.json"
        res = requests.get(url, headers={"X-Shopify-Access-Token": creds["access_token"]}, timeout=20)
        print(res.status_code, res.json() if res.ok else res.text[:500])
        return
    if args.debug_email:
        store_key = "im" if (args.store or "IA").strip().upper() == "IA" else (args.store or "IA").strip().lower()
        creds = get_creds_with_valid_token(store_key)
        api_version = creds.get("api_version") or settings.SHOPIFY_API_VERSION
        base = f"https://{creds['shop_domain']}/admin/api/{api_version}"
        headers = {"X-Shopify-Access-Token": creds["access_token"], "Content-Type": "application/json"}
        email = args.debug_email.strip()
        customer_res = requests.get(
            f"{base}/customers/search.json",
            headers=headers,
            params={
                "query": f"email:{email}",
                "fields": "id,email,first_name,last_name,orders_count,total_spent",
                "limit": 5,
            },
            timeout=20,
        )
        customers = customer_res.json().get("customers") if customer_res.ok else None
        print({
            "customer_search_status": customer_res.status_code,
            "customer_call_limit": customer_res.headers.get("X-Shopify-Shop-Api-Call-Limit"),
            "customers": customers,
        })
        customer_id = (customers or [{}])[0].get("id")
        for label, params in [
            ("orders_by_email", {"email": email}),
            ("orders_by_customer_id", {"customer_id": customer_id} if customer_id else {}),
        ]:
            if not params:
                continue
            order_res = requests.get(
                f"{base}/orders.json",
                headers=headers,
                params={
                    "status": "any",
                    "limit": 5,
                    "fields": "id,name,email,customer,created_at,total_price,financial_status",
                    **params,
                },
                timeout=20,
            )
            payload = order_res.json() if order_res.ok else {}
            print({
                "label": label,
                "status": order_res.status_code,
                "call_limit": order_res.headers.get("X-Shopify-Shop-Api-Call-Limit"),
                "orders": payload.get("orders"),
                "body": None if order_res.ok else order_res.text[:500],
            })
        if customer_id:
            graphql_res = requests.post(
                f"{base}/graphql.json",
                headers=headers,
                json={
                    "query": """
                    query DebugCustomerOrders($id: ID!) {
                      customer(id: $id) {
                        id
                        email
                        amountSpent { amount }
                        numberOfOrders
                        orders(first: 10, sortKey: CREATED_AT, reverse: true) {
                          edges {
                            node {
                              id
                              name
                              createdAt
                              displayFinancialStatus
                              currentTotalPriceSet { shopMoney { amount currencyCode } }
                            }
                          }
                        }
                      }
                    }
                    """,
                    "variables": {"id": f"gid://shopify/Customer/{customer_id}"},
                },
                timeout=20,
            )
            print({
                "label": "graphql_customer_orders",
                "status": graphql_res.status_code,
                "call_limit": graphql_res.headers.get("X-Shopify-Shop-Api-Call-Limit"),
                "body": graphql_res.json() if graphql_res.ok else graphql_res.text[:500],
            })
        return

    stores = [s.strip().upper() for s in args.store.split(",") if s.strip()] or None
    result = repair_missing_customer_order_metrics(
        limit=args.limit,
        stores=stores,
        dry_run=not args.run,
    )
    print(result)


if __name__ == "__main__":
    main()
