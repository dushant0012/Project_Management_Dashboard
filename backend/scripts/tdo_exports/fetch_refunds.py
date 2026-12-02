"""Pull every refund that happened inside the window, with its own date.

Shopify's "Total sales" subtracts a return on the day the RETURN happened, not
the day the order was placed. So a refund on 2026-11-29 against an order from
September still reduces 2026-11-29. Any order refunded in the window has
updated_at inside it, so that is what we filter on.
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
OUT = paths.cache_dir("shopdata", "refunds_all")
os.makedirs(OUT, exist_ok=True)
DB = paths.db_path()
API_VERSION = "2024-04"
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))


def creds():
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT access_token, shop_domain FROM store_credentials "
                       "WHERE LOWER(store_name) = 'tdo'").fetchone()
    conn.close()
    if not row or not row["access_token"]:
        sys.exit("no live TDO token")
    return row["shop_domain"], row["access_token"]


DOMAIN, TOKEN = creds()
URL = "https://{}/admin/api/{}/graphql.json".format(DOMAIN, API_VERSION)

Q = """
query R($cursor: String, $q: String!) {
  orders(first: 100, after: $cursor, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      name
      createdAt
      refunds {
        id
        createdAt
        totalRefundedSet { shopMoney { amount } }
      }
    }
  }
}
"""


def call(variables, retries=6):
    body = json.dumps({"query": Q, "variables": variables}).encode("utf-8")
    req = urllib.request.Request(URL, data=body, headers={
        "Content-Type": "application/json", "X-Shopify-Access-Token": TOKEN})
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(4 * (attempt + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError, OSError):
            # A mid-stream read timeout arrives as a bare TimeoutError, not a
            # URLError, and silently truncated the first run.
            if attempt < retries - 1:
                time.sleep(4 * (attempt + 1))
                continue
            raise
        if payload.get("errors"):
            msg = json.dumps(payload["errors"])
            if "THROTTLED" in msg.upper() and attempt < retries - 1:
                time.sleep(6 * (attempt + 1))
                continue
            raise RuntimeError("GraphQL: " + msg[:400])
        cost = payload.get("extensions", {}).get("cost", {})
        if cost.get("throttleStatus", {}).get("currentlyAvailable", 20000) < 5000:
            time.sleep(2.0)
        return payload["data"]["orders"]
    raise RuntimeError("retries exhausted")


def main():
    # No upper bound: an order refunded on 2026-11-29 and then touched again on
    # 2026-11-30 (fulfillment, note, tag) has updated_at past the window end and
    # was being missed, which left $847 of the 2026-11-29 gap unexplained.
    q = "updated_at:>={}".format(START)
    cursor, page, total, nref = None, 0, 0, 0
    t0 = time.time()
    while True:
        path = os.path.join(OUT, "r_%04d.json" % page)
        if os.path.exists(path):
            data = json.load(open(path, encoding="utf-8"))
        else:
            data = call({"cursor": cursor, "q": q})
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(data, fh)
        total += len(data["nodes"])
        nref += sum(len(n.get("refunds") or []) for n in data["nodes"])
        if page % 20 == 0:
            print("  page %4d  orders %6d  refunds %5d  %4.0fs" % (
                page, total, nref, time.time() - t0))
        if not data["pageInfo"]["hasNextPage"]:
            break
        cursor = data["pageInfo"]["endCursor"]
        page += 1
    print("DONE: %d orders scanned, %d refunds, %d pages, %.0fs" % (
        total, nref, page + 1, time.time() - t0))


if __name__ == "__main__":
    main()
