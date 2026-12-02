"""Bulk-export every TDO order in the window WITH line items, address and discounts.

Uses Shopify's bulk operation API: one query, one JSONL download, no pagination.
Writes shopdata/bulk_orders.jsonl.
"""
import json
import os
import sqlite3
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
JSONL = os.path.join(OUT, "bulk_orders.jsonl")

DB = paths.db_path()
API_VERSION = "2024-04"
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))


def creds():
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        "SELECT access_token, shop_domain FROM store_credentials "
        "WHERE LOWER(store_name) = 'tdo'"
    ).fetchone()
    conn.close()
    if not row or not row["access_token"]:
        sys.exit("no live TDO token")
    return row["shop_domain"], row["access_token"]


DOMAIN, TOKEN = creds()
URL = "https://{}/admin/api/{}/graphql.json".format(DOMAIN, API_VERSION)


def call(query):
    body = json.dumps({"query": query}).encode("utf-8")
    req = urllib.request.Request(URL, data=body, headers={
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": TOKEN,
    })
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.HTTPError, urllib.error.URLError):
            if attempt < 4:
                time.sleep(4 * (attempt + 1))
                continue
            raise
        if payload.get("errors"):
            raise RuntimeError(json.dumps(payload["errors"])[:500])
        return payload["data"]
    raise RuntimeError("retries exhausted")


INNER = """
{
  orders(query: "created_at:>=%s created_at:<=%sT23:59:59Z", sortKey: CREATED_AT) {
    edges { node {
      id
      name
      createdAt
      test
      cancelledAt
      displayFinancialStatus
      totalPriceSet { shopMoney { amount } }
      currentTotalPriceSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      discountCodes
      customer { id numberOfOrders }
      shippingAddress { countryCode provinceCode city }
      customerJourneySummary {
        daysToConversion
        momentsCount { count }
        firstVisit { source sourceType referrerUrl landingPage
                     utmParameters { source medium campaign content term } }
        lastVisit  { source sourceType referrerUrl landingPage
                     utmParameters { source medium campaign content term } }
      }
      lineItems { edges { node {
        id
        name
        sku
        quantity
        vendor
        originalTotalSet { shopMoney { amount } }
        discountedTotalSet { shopMoney { amount } }
        product { id productType }
      } } }
    } }
  }
}
""" % (START, END)

RUN = """
mutation {
  bulkOperationRunQuery(query: \"\"\"%s\"\"\") {
    bulkOperation { id status }
    userErrors { field message }
  }
}
""" % INNER

POLL = """
{ currentBulkOperation(type: QUERY) {
    id status errorCode objectCount fileSize url createdAt completedAt } }
"""


def main():
    if os.path.exists(JSONL) and os.path.getsize(JSONL) > 0:
        print("already have", JSONL, round(os.path.getsize(JSONL) / 1048576, 1), "MB")
        return

    cur = call(POLL)["currentBulkOperation"]
    if cur and cur["status"] in ("RUNNING", "CREATED"):
        print("a bulk op is already running; waiting on it:", cur["id"])
    else:
        res = call(RUN)["bulkOperationRunQuery"]
        if res["userErrors"]:
            sys.exit("bulk start failed: " + json.dumps(res["userErrors"]))
        print("started", res["bulkOperation"]["id"])

    waited = 0
    while True:
        time.sleep(5)
        waited += 5
        op = call(POLL)["currentBulkOperation"]
        status = op["status"]
        print("  %4ds  %-10s objects=%s" % (waited, status, op.get("objectCount")))
        if status == "COMPLETED":
            break
        if status in ("FAILED", "CANCELED", "EXPIRED"):
            sys.exit("bulk op {}: {}".format(status, op.get("errorCode")))
        if waited > 1800:
            sys.exit("timed out waiting for bulk op")

    url = op.get("url")
    if not url:
        sys.exit("completed but no url (zero rows?)")
    print("downloading", round(int(op.get("fileSize") or 0) / 1048576, 1), "MB")
    urllib.request.urlretrieve(url, JSONL)
    n = sum(1 for _ in open(JSONL, encoding="utf-8"))
    print("DONE:", JSONL, n, "jsonl rows")


if __name__ == "__main__":
    main()
