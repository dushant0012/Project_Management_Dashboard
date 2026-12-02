"""Pull every TDO Shopify order for the 90-day window with last-click attribution.

Writes raw pages to shopdata/orders_<n>.json so re-runs are cheap and nothing
large ever has to pass through the model's context.
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

import os  # noqa: E402
import sys  # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402


HERE = os.path.dirname(os.path.abspath(__file__))
OUT = paths.cache_dir("shopdata")
os.makedirs(OUT, exist_ok=True)

START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))

# The .env copy of the token is stale; the live one is rotated into app.db.
DB = paths.db_path()
API_VERSION = os.environ.get("TDO_API_VERSION", "2024-04")


def load_creds():
    import sqlite3

    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        "SELECT access_token, shop_domain, api_version "
        "FROM store_credentials WHERE LOWER(store_name) = 'tdo'"
    ).fetchone()
    conn.close()
    if not row or not row["access_token"]:
        sys.exit("no live TDO token in store_credentials")
    return row["shop_domain"], row["access_token"]


DOMAIN, TOKEN = load_creds()
URL = "https://{}/admin/api/{}/graphql.json".format(DOMAIN, API_VERSION)


def call(query, variables=None, retries=5):
    body = json.dumps({"query": query, "variables": variables or {}}).encode("utf-8")
    req = urllib.request.Request(
        URL,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": TOKEN,
            "Accept": "application/json",
        },
    )
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(3 * (attempt + 1))
                continue
            raise
        except urllib.error.URLError:
            if attempt < retries - 1:
                time.sleep(3 * (attempt + 1))
                continue
            raise
        if payload.get("errors"):
            msg = json.dumps(payload["errors"])[:400]
            if "THROTTLED" in msg.upper() and attempt < retries - 1:
                time.sleep(5 * (attempt + 1))
                continue
            raise RuntimeError("GraphQL error: " + msg)
        # Stay well clear of the leaky bucket.
        cost = payload.get("extensions", {}).get("cost", {})
        left = cost.get("throttleStatus", {}).get("currentlyAvailable", 20000)
        if left < 4000:
            time.sleep(2.0)
        return payload["data"]
    raise RuntimeError("exhausted retries")


SHOP_Q = "{ shop { name ianaTimezone currencyCode myshopifyDomain } }"

ORDERS_Q = """
query Orders($cursor: String, $q: String!) {
  orders(first: 250, after: $cursor, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      name
      createdAt
      processedAt
      test
      cancelledAt
      displayFinancialStatus
      displayFulfillmentStatus
      currentTotalPriceSet { shopMoney { amount } }
      totalPriceSet { shopMoney { amount } }
      currentSubtotalPriceSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      totalTaxSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
      currentTotalDiscountsSet { shopMoney { amount } }
      subtotalPriceSet { shopMoney { amount } }
      currentTotalTaxSet { shopMoney { amount } }
      customer { id numberOfOrders }
      subtotalLineItemsQuantity
      currentSubtotalLineItemsQuantity
      customerJourneySummary {
        momentsCount { count precision }
        customerOrderIndex
        daysToConversion
        firstVisit {
          source sourceType referrerUrl landingPage occurredAt
          utmParameters { source medium campaign content term }
        }
        lastVisit {
          source sourceType referrerUrl landingPage occurredAt
          utmParameters { source medium campaign content term }
        }
      }
    }
  }
}
"""


def main():
    shop = call(SHOP_Q)["shop"]
    print("shop: {} | tz {} | {}".format(shop["name"], shop["ianaTimezone"], shop["currencyCode"]))
    with open(os.path.join(OUT, "shop.json"), "w", encoding="utf-8") as fh:
        json.dump(shop, fh, indent=2)

    q = "created_at:>={} created_at:<={}T23:59:59Z".format(START, END)
    cursor, page, total = None, 0, 0
    while True:
        path = os.path.join(OUT, "orders_%03d.json" % page)
        if os.path.exists(path):
            cached = json.load(open(path, encoding="utf-8"))
            total += len(cached["nodes"])
            print("  page %3d cached  (%d orders, running %d)" % (page, len(cached["nodes"]), total))
            if not cached["pageInfo"]["hasNextPage"]:
                break
            cursor = cached["pageInfo"]["endCursor"]
            page += 1
            continue

        data = call(ORDERS_Q, {"cursor": cursor, "q": q})["orders"]
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
        total += len(data["nodes"])
        print("  page %3d fetched (%d orders, running %d)" % (page, len(data["nodes"]), total))
        if not data["pageInfo"]["hasNextPage"]:
            break
        cursor = data["pageInfo"]["endCursor"]
        page += 1

    print("DONE: %d orders across %d pages" % (total, page + 1))


if __name__ == "__main__":
    main()
