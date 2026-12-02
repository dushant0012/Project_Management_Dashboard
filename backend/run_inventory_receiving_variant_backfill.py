"""Restore current Shopify variants referenced by returns but absent from the local catalogue.

Only a live Shopify product containing the return's exact variant ID is saved.
The API schedules the exact-variant pass after startup and daily. To run that
pass manually from backend: python run_inventory_receiving_variant_backfill.py --variants-only
The full product pass remains available without the flag for manual repairs.
"""

import json
import sqlite3
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone

import requests

from config import settings
from database import get_db
from routes.products import _save_live_store_inventory
from services.shopify_service import get_creds_with_valid_token
from services.variant_sync import sync_variants_for_product


QUERY = """query($ids:[ID!]!) {
  nodes(ids:$ids) {
    ... on Product {
      id
      variants(first:50) {
        nodes {
          id sku title price compareAtPrice inventoryQuantity
          selectedOptions { name value }
          inventoryItem { id tracked }
        }
        pageInfo { hasNextPage }
      }
    }
  }
}"""

VARIANT_QUERY = """query($ids:[ID!]!) {
  nodes(ids:$ids) {
    ... on ProductVariant {
      id sku title price compareAtPrice inventoryQuantity
      product { id }
      selectedOptions { name value }
      inventoryItem { id tracked }
    }
  }
}"""


def numeric_id(value):
    return str(value or "").rsplit("/", 1)[-1]


def candidates(conn):
    known = {(str(row["store_name"]).upper(), str(row["variant_id"])) for row in conn.execute(
        "SELECT store_name,variant_id FROM product_variants")}
    cases = {}
    for row in conn.execute("SELECT id,store_id,record_json FROM sop_return_cases"):
        document = json.loads(row["record_json"])
        if (document.get("merged_into") or document.get("cancellation_verified")
                or document.get("original_obligation") in {"waived", "resolved"}):
            continue
        source_items = (document.get("raw_payload") or {}).get("items") or []
        cases[row["id"]] = (str(row["store_id"] or "").upper(), {
            str(item.get("id")): item for item in source_items if isinstance(item, dict) and item.get("id")})
    missing = defaultdict(lambda: defaultdict(set))
    for line in conn.execute("SELECT case_id,source_id,record_json FROM sop_return_children WHERE kind='items'"):
        case = cases.get(line["case_id"])
        if not case:
            continue
        store, source_items = case
        source = source_items.get(str(line["source_id"])) or {}
        detail = json.loads(line["record_json"])
        variant = numeric_id(detail.get("variant_id") or source.get("variantId"))
        product = numeric_id(source.get("productId"))
        if store and variant.isdigit() and product.isdigit() and (store, variant) not in known:
            missing[store][product].add(variant)
    return missing


def read_batch(session, url, token, source_ids, *, kind="Product", query=QUERY):
    ids = [f"gid://shopify/{kind}/{source_id}" for source_id in source_ids]
    for attempt in range(5):
        try:
            response = session.post(url, json={"query": query, "variables": {"ids": ids}},
                                    headers={"X-Shopify-Access-Token": token}, timeout=45)
        except requests.RequestException:
            time.sleep(min(20, 2 ** attempt))
            continue
        if response.status_code == 429 or response.status_code >= 500:
            time.sleep(min(20, 2 ** attempt))
            continue
        response.raise_for_status()
        body = response.json()
        if body.get("errors"):
            if any("throttled" in str(error).lower() for error in body["errors"]):
                time.sleep(min(20, 2 ** attempt))
                continue
            raise RuntimeError(str(body["errors"])[:400])
        return (body.get("data") or {}).get("nodes") or []
    raise RuntimeError("Shopify did not complete the batch after retries")


def variant_row(node):
    options = [str(option.get("value") or "") for option in node.get("selectedOptions") or []]
    inventory = node.get("inventoryItem") or {}
    return {
        "id": numeric_id(node.get("id")), "sku": node.get("sku") or "",
        "title": node.get("title") or "", "option1": options[0] if options else "",
        "option2": options[1] if len(options) > 1 else "",
        "option3": options[2] if len(options) > 2 else "",
        "inventory_item_id": numeric_id(inventory.get("id")) if inventory.get("id") else "",
        "inventory_management": "shopify" if inventory.get("tracked") else None,
        "inventory_quantity": node.get("inventoryQuantity"),
        "price": node.get("price") or "", "compare_at_price": node.get("compareAtPrice") or "",
    }


def run_variant_pass():
    """Recover exact live variants that a product REST response omitted."""
    with get_db() as conn:
        missing = candidates(conn)
    total_saved = 0
    for store, products in missing.items():
        expected = defaultdict(set)
        for product_id, variants in products.items():
            for variant_id in variants:
                expected[variant_id].add(product_id)
        credentials = get_creds_with_valid_token(store)
        version = credentials.get("api_version") or settings.SHOPIFY_API_VERSION
        url = f"https://{credentials['shop_domain']}/admin/api/{version}/graphql.json"
        variant_ids = list(expected)
        print(store, "exact missing variants", len(variant_ids), flush=True)
        with requests.Session() as session:
            for offset in range(0, len(variant_ids), 100):
                batch = variant_ids[offset:offset + 100]
                nodes = read_batch(session, url, credentials["access_token"], batch,
                                   kind="ProductVariant", query=VARIANT_QUERY)
                found = defaultdict(list)
                for variant_id, node in zip(batch, nodes):
                    if not node or numeric_id(node.get("id")) != variant_id:
                        continue
                    product_id = numeric_id((node.get("product") or {}).get("id"))
                    if product_id in expected[variant_id]:
                        found[product_id].append(variant_row(node))
                checked_at = datetime.now(timezone.utc).isoformat()
                with get_db(write=True) as conn:
                    for product_id, rows in found.items():
                        total_saved += _save_live_store_inventory(
                            conn, store, product_id, rows, checked_at, reconcile=False)
                if offset % 500 == 0 or offset + len(batch) == len(variant_ids):
                    print(store, "variants checked", min(offset + len(batch), len(variant_ids)),
                          "/", len(variant_ids), "restored", total_saved, flush=True)
                time.sleep(0.1)
    print("Exact variant pass restored", total_saved, flush=True)


def run():
    with get_db() as conn:
        missing = candidates(conn)
    print("Candidate products:", {store: len(products) for store, products in missing.items()}, flush=True)
    total_saved = total_missing = total_large = 0
    for store, products in missing.items():
        credentials = get_creds_with_valid_token(store)
        version = credentials.get("api_version") or settings.SHOPIFY_API_VERSION
        url = f"https://{credentials['shop_domain']}/admin/api/{version}/graphql.json"
        product_ids = list(products)
        large_products = []
        with requests.Session() as session:
            for offset in range(0, len(product_ids), 10):
                batch = product_ids[offset:offset + 10]
                nodes = read_batch(session, url, credentials["access_token"], batch)
                checked_at = datetime.now(timezone.utc).isoformat()
                with get_db(write=True) as conn:
                    for product_id, node in zip(batch, nodes):
                        if not node or numeric_id(node.get("id")) != product_id:
                            total_missing += 1
                            continue
                        variants = node.get("variants") or {}
                        if (variants.get("pageInfo") or {}).get("hasNextPage"):
                            large_products.append(product_id)
                            continue
                        rows = [variant_row(variant) for variant in variants.get("nodes") or []]
                        if not products[product_id].intersection(row["id"] for row in rows):
                            total_missing += 1
                            continue
                        total_saved += _save_live_store_inventory(conn, store, product_id, rows, checked_at)
                if offset % 100 == 0 or offset + len(batch) == len(product_ids):
                    print(store, "products", min(offset + len(batch), len(product_ids)), "/", len(product_ids),
                          "variants saved", total_saved, "unavailable", total_missing,
                          "large products pending", len(large_products), flush=True)
                time.sleep(0.25)
        for product_id in large_products:
            total_saved += sync_variants_for_product(store, product_id)
            total_large += 1
    print("Finished:", {"variants_saved": total_saved, "unavailable_products": total_missing,
                        "large_products_retried": total_large}, flush=True)


if __name__ == "__main__":
    if "--variants-only" in sys.argv[1:]:
        run_variant_pass()
    else:
        run()
        run_variant_pass()
