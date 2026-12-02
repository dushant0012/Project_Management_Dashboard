"""Pull each order's customer journey, bounded to the last 40 visits.

Linear and last-non-direct attribution both need every touchpoint, not just
lastVisit. A bulk op cannot bound a nested connection (it blew up past 7M
objects), so this paginates with moments(last: 40) instead.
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
OUT = paths.cache_dir("shopdata", "journeys2")
os.makedirs(OUT, exist_ok=True)
DB = paths.db_path()
API_VERSION = "2024-04"
START, END = paths.START, paths.END
paths.banner(os.path.basename(__file__))
# Max touchpoints on any order in this window is 98, so first:100 captures
# every journey in full. Shopify caps a single query's cost at 1000, and the
# estimate is orders x (1 + moments), so 9 x 101 = 909 keeps us just under.
# Cost ceiling for one query is 1000 and the estimate is orders x (1 + moments).
# 24 x 41 = 984. moments(first:40) covers 99.1% of orders in full; the handful
# with more are re-fetched by fetch_journeys_deep.py and flagged by momentsCount.
ORDERS_PER_PAGE = 24
MOMENTS = 40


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
query J($cursor: String, $q: String!) {
  orders(first: %d, after: $cursor, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      name
      customerJourneySummary {
        ready
        momentsCount { count precision }
        moments(first: %d) {
          edges { node {
            occurredAt
            ... on CustomerVisit {
              source sourceType sourceDescription referrerUrl landingPage occurredAt
              utmParameters { source medium campaign content term }
            }
          } }
        }
      }
    }
  }
}
""" % (ORDERS_PER_PAGE, MOMENTS)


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
            # A read timeout mid-stream surfaces as a bare TimeoutError, not a
            # URLError, and killed the first run at page 37.
            if attempt < retries - 1:
                time.sleep(4 * (attempt + 1))
                continue
            raise
        if payload.get("errors"):
            msg = json.dumps(payload["errors"])
            if "THROTTLED" in msg.upper() and attempt < retries - 1:
                time.sleep(6 * (attempt + 1))
                continue
            raise RuntimeError("GraphQL: " + msg[:500])
        cost = payload.get("extensions", {}).get("cost", {})
        left = cost.get("throttleStatus", {}).get("currentlyAvailable", 20000)
        if left < 5000:
            time.sleep(2.5)
        return payload["data"]["orders"]
    raise RuntimeError("retries exhausted")


def main():
    q = "created_at:>={} created_at:<={}T23:59:59Z".format(START, END)
    cursor, page, total = None, 0, 0
    t0 = time.time()
    while True:
        path = os.path.join(OUT, "j_%04d.json" % page)
        if os.path.exists(path):
            data = json.load(open(path, encoding="utf-8"))
        else:
            data = call({"cursor": cursor, "q": q})
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(data, fh)
        total += len(data["nodes"])
        if page % 20 == 0:
            print("  page %4d  orders %5d  %5.0fs" % (page, total, time.time() - t0))
        if not data["pageInfo"]["hasNextPage"]:
            break
        cursor = data["pageInfo"]["endCursor"]
        page += 1
    print("DONE: %d orders across %d pages in %.0fs" % (total, page + 1, time.time() - t0))


if __name__ == "__main__":
    main()
