"""
Sync Shopify variants for one local vendor before a targeted GMC fetch.

Reads product IDs from backend/data.db dashboard and upserts variants/images
into backend/app.db through the existing services.variant_sync helper.
"""

import argparse
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = SCRIPT_DIR.parent
DEFAULT_PRODUCTS_DB = BACKEND_DIR / "data.db"
DEFAULT_APP_DB = BACKEND_DIR / "app.db"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _normalize_style(value: str) -> str:
    return "".join(ch for ch in str(value or "").upper() if ch.isalnum())


def load_vendor_products(products_db: Path, vendor: str) -> list[dict]:
    if not products_db.exists():
        raise FileNotFoundError(f"Products DB not found: {products_db}")

    with sqlite3.connect(products_db) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT style, vendor, tdo_product_id, tdo_admin_link, tdo_store_link
            FROM dashboard
            WHERE UPPER(TRIM(vendor)) = UPPER(TRIM(?))
              AND style IS NOT NULL
              AND TRIM(style) != ''
              AND TRIM(style) NOT LIKE '#%'
            ORDER BY style
            """,
            (vendor,),
        ).fetchall()

    products = []
    seen_product_ids = set()
    for row in rows:
        product_id = str(row["tdo_product_id"] or "").strip()
        if not product_id or product_id in seen_product_ids:
            continue
        seen_product_ids.add(product_id)
        products.append(
            {
                "style": str(row["style"] or "").strip(),
                "style_key": _normalize_style(row["style"]),
                "product_id": product_id,
                "admin_link": row["tdo_admin_link"] or "",
                "store_link": row["tdo_store_link"] or "",
            }
        )
    return products


def existing_variant_counts(app_db: Path, store_name: str) -> dict[str, int]:
    if not app_db.exists():
        return {}
    with sqlite3.connect(app_db) as conn:
        rows = conn.execute(
            """
            SELECT product_id, COUNT(*) AS count
            FROM product_variants
            WHERE UPPER(TRIM(store_name)) = UPPER(TRIM(?))
            GROUP BY product_id
            """,
            (store_name,),
        ).fetchall()
    return {str(product_id): int(count) for product_id, count in rows}


def write_checkpoint(path: Path, payload: dict) -> None:
    with path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync TDO vendor variants from Shopify")
    parser.add_argument("--vendor", default="The Dress Outlet")
    parser.add_argument("--store", default="tdo")
    parser.add_argument("--products-db", type=Path, default=DEFAULT_PRODUCTS_DB)
    parser.add_argument("--app-db", type=Path, default=DEFAULT_APP_DB)
    parser.add_argument("--force", action="store_true", help="Re-sync products that already have variants")
    parser.add_argument("--sleep", type=float, default=0.25, help="Delay between Shopify product requests")
    parser.add_argument("--checkpoint", type=Path, default=SCRIPT_DIR / "tdo_vendor_variant_sync_checkpoint.json")
    args = parser.parse_args()

    from services.variant_sync import sync_variants_for_product

    products = load_vendor_products(args.products_db, args.vendor)
    existing = existing_variant_counts(args.app_db, args.store.upper())
    pending = [
        product
        for product in products
        if args.force or existing.get(product["product_id"], 0) <= 0
    ]

    print(f"Vendor: {args.vendor}")
    print(f"Dashboard products: {len(products)}")
    print(f"Already cached: {len(products) - len(pending)}")
    print(f"Need Shopify sync: {len(pending)}")

    started_at = time.perf_counter()
    result = {
        "vendor": args.vendor,
        "store": args.store,
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "dashboardProducts": len(products),
        "alreadyCached": len(products) - len(pending),
        "synced": [],
        "failed": [],
    }

    for index, product in enumerate(pending, start=1):
        item_started = time.perf_counter()
        count = 0
        ok = False
        try:
            count = sync_variants_for_product(args.store, product["product_id"])
            ok = count > 0
        except Exception as exc:
            result["failed"].append({**product, "error": str(exc)})
        else:
            bucket = result["synced"] if ok else result["failed"]
            bucket.append({**product, "variants": count})

        item_seconds = max(time.perf_counter() - item_started, 0.001)
        total_seconds = max(time.perf_counter() - started_at, 0.001)
        status = "synced" if ok else "failed"
        print(
            f"{index}/{len(pending)} {status}: style {product['style']} "
            f"product {product['product_id']} variants={count} "
            f"(request {1 / item_seconds:.2f}/sec, avg {index / total_seconds:.2f}/sec)"
        )
        result["updatedAt"] = datetime.now(timezone.utc).isoformat()
        write_checkpoint(args.checkpoint, result)
        if args.sleep > 0:
            time.sleep(args.sleep)

    result["finishedAt"] = datetime.now(timezone.utc).isoformat()
    write_checkpoint(args.checkpoint, result)

    print("Done")
    print(f"Synced products: {len(result['synced'])}")
    print(f"Failed/missing products: {len(result['failed'])}")
    print(f"Checkpoint: {args.checkpoint}")
    return 0 if not result["failed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
