import os
import re
from collections import defaultdict
from pathlib import Path

from database import get_db


DESTINATION_CHANNELS = {
    "SurfacesAcrossGoogle": "freeListings",
    "Shopping": "shoppingAds",
    "DisplayAds": "displayAds",
}

CHANNEL_LABELS = {
    "freeListings": "Free Listings",
    "shoppingAds": "Shopping Ads",
    "displayAds": "Display Ads",
}


def _errorsheet_dir() -> Path:
    return Path(__file__).resolve().parents[1] / "errorsheet"


def _variant_id_from_gmc_product_id(product_id: str) -> str:
    match = re.search(r"_([0-9]+)$", product_id or "")
    return match.group(1) if match else ""


def _country_from_gmc_product_id(product_id: str) -> str:
    match = re.match(r"online:[^:]+:([^:]+):", product_id or "")
    return match.group(1) if match else ""


def _lookup_variants_by_sku(variant_skus: list[str]) -> dict[str, dict]:
    unique_skus = list(dict.fromkeys(s.strip() for s in variant_skus if s and s.strip()))
    if not unique_skus:
        return {}

    placeholders = ",".join("?" for _ in unique_skus)
    query = f"""
        SELECT sku, product_id, variant_id, store_name, title
          FROM product_variants
         WHERE lower(trim(sku)) IN ({placeholders})
           AND product_id IS NOT NULL
           AND trim(cast(product_id AS TEXT)) != ''
           AND variant_id IS NOT NULL
           AND trim(cast(variant_id AS TEXT)) != ''
         ORDER BY CASE WHEN lower(coalesce(store_name, '')) = 'tdo' THEN 0 ELSE 1 END,
                  updated_at DESC,
                  id DESC
    """
    params = [sku.lower() for sku in unique_skus]

    by_sku: dict[str, dict] = {}
    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()
        for row in rows:
            sku = str(row["sku"] or "").strip()
            if not sku:
                continue
            key = sku.lower()
            by_sku.setdefault(key, {
                "sku": sku,
                "product_id": str(row["product_id"]).strip(),
                "variant_id": str(row["variant_id"]).strip(),
                "store_name": str(row["store_name"] or "").strip(),
                "title": str(row["title"] or "").strip(),
            })
    return by_sku


def _build_gmc_product_ids(product_id: str, variant_id: str, countries: tuple[str, ...]) -> list[str]:
    ids = []
    for country in countries:
        country = country.strip().upper()
        if country:
            ids.append(f"online:en:{country}:shopify_{country}_{product_id}_{variant_id}")
    return ids


def _status_rank(status: str) -> int:
    value = (status or "").lower()
    if value == "disapproved":
        return 0
    if value == "limited":
        return 1
    if value == "pending":
        return 2
    if value == "approved":
        return 3
    if value == "unaffected":
        return 4
    return 5


def _summarize_channels(statuses: list[dict], variants: list[dict]) -> dict:
    values: dict[str, list[dict]] = defaultdict(list)
    for status in statuses:
        sku = status.get("_variantSku")
        for destination in status.get("destinationStatuses", []) or []:
            key = DESTINATION_CHANNELS.get(destination.get("destination"))
            if not key:
                continue
            values[key].append({
                "status": destination.get("status") or "unknown",
                "destination": destination.get("destination"),
                "variantSku": sku,
                "productId": status.get("productId"),
                "country": _country_from_gmc_product_id(status.get("productId", "")),
                "approvedCountries": destination.get("approvedCountries", []),
                "disapprovedCountries": destination.get("disapprovedCountries", []),
                "pendingCountries": destination.get("pendingCountries", []),
            })

    # Check if all variants failed to map
    all_failed_to_map = all(v.get("mappingStatus") == "unavailable" for v in variants) if variants else False

    channels = {}
    for key, label in CHANNEL_LABELS.items():
        rows = values.get(key, [])
        if not rows:
            if all_failed_to_map:
                status_val = "Unable to check live GMC status"
            else:
                status_val = "Not returned by GMC"
            channels[key] = {"label": label, "status": status_val, "items": []}
            continue
            
        # Check for mixed statuses across the returned rows
        unique_statuses = set(item.get("status", "").lower() for item in rows)
        if len(unique_statuses) > 1:
            status_val = "mixed"
        elif unique_statuses:
            status_val = list(unique_statuses)[0]
        else:
            status_val = "unknown"
            
        channels[key] = {
            "label": label,
            "status": status_val,
            "items": rows,
        }
    return channels


def _dedupe_issues(statuses: list[dict]) -> list[dict]:
    grouped: dict[tuple, dict] = {}
    for status in statuses:
        sku = status.get("_variantSku")
        product_id = status.get("productId")
        for issue in status.get("itemLevelIssues", []) or []:
            key = (
                issue.get("code") or "",
                issue.get("attributeName") or "",
                issue.get("destination") or "",
                issue.get("description") or "",
                issue.get("detail") or "",
                issue.get("resolution") or "",
                issue.get("servability") or "",
            )
            if key not in grouped:
                grouped[key] = {
                    "variantSkus": [],
                    "productIds": [],
                    "code": issue.get("code"),
                    "attributeName": issue.get("attributeName"),
                    "destination": issue.get("destination"),
                    "description": issue.get("description"),
                    "detail": issue.get("detail"),
                    "resolution": issue.get("resolution"),
                    "servability": issue.get("servability"),
                    "documentation": issue.get("documentation"),
                    "applicableCountries": issue.get("applicableCountries", []),
                }
            if sku and sku not in grouped[key]["variantSkus"]:
                grouped[key]["variantSkus"].append(sku)
            if product_id and product_id not in grouped[key]["productIds"]:
                grouped[key]["productIds"].append(product_id)
    return list(grouped.values())


def fetch_listing_health_gmc_status(parent_sku: str, variant_skus: list[str]) -> dict:
    from errorsheet.gmc_backend_updated import (
        DEFAULT_GMC_COUNTRIES,
        GMCErrorExtractor,
    )

    exact_skus = list(dict.fromkeys(s.strip() for s in variant_skus if s and s.strip()))
    variant_map = _lookup_variants_by_sku(exact_skus)

    variants = []
    gmc_ids = []
    id_to_sku = {}

    for sku in exact_skus:
        mapping = variant_map.get(sku.lower())
        if not mapping:
            # Fallback lookup to Shopify
            from services.shopify_service import get_all_stores, graphql_search_variant_by_sku
            found_shopify = None
            try:
                stores = get_all_stores()
                for store in stores:
                    store_name = store["store_name"]
                    res = graphql_search_variant_by_sku(store_name, sku)
                    if res:
                        found_shopify = res
                        break
            except Exception as e:
                print(f"[ListingHealthGmcService] Shopify fallback search failed for SKU {sku}: {e}")

            if found_shopify:
                # Persist mapping to DB for future lookups
                try:
                    with get_db() as conn:
                        conn.execute(
                            """
                            INSERT OR REPLACE INTO product_variants 
                            (store_name, product_id, variant_id, sku, title, updated_at) 
                            VALUES (?, ?, ?, ?, ?, datetime('now'))
                            """,
                            (
                                found_shopify["store_name"],
                                found_shopify["product_id"],
                                found_shopify["variant_id"],
                                found_shopify["sku"],
                                found_shopify["title"],
                            )
                        )
                        conn.commit()
                except Exception as db_err:
                    print(f"[ListingHealthGmcService] Failed to persist Shopify fallback mapping to DB: {db_err}")
                
                mapping = found_shopify

        if not mapping:
            variants.append({
                "variantSku": sku,
                "mappingStatus": "unavailable",
                "message": f"GMC mapping unavailable for {sku}",
            })
            continue

        product_ids = _build_gmc_product_ids(
            mapping["product_id"],
            mapping["variant_id"],
            DEFAULT_GMC_COUNTRIES,
        )
        variants.append({
            "variantSku": sku,
            "mappingStatus": "mapped",
            "shopifyProductId": mapping["product_id"],
            "shopifyVariantId": mapping["variant_id"],
            "storeName": mapping["store_name"],
            "gmcProductIds": product_ids,
        })
        for product_id in product_ids:
            gmc_ids.append(product_id)
            id_to_sku[product_id] = sku

    statuses: list[dict] = []
    error = None
    if gmc_ids:
        errorsheet_dir = _errorsheet_dir()
        merchant_id = os.getenv("GMC_MERCHANT_ID", "7415956").strip()
        token_path = str(errorsheet_dir / "token.json")
        client_secret_path = str(errorsheet_dir / "client_secret.json")

        try:
            extractor = GMCErrorExtractor(merchant_id).authenticate_with_token(
                token_path=token_path,
                client_secret_path=client_secret_path,
            )
            statuses = extractor.fetch_product_statuses_by_ids(gmc_ids, batch_size=400)
        except Exception as exc:
            error = f"Unable to load live Google Merchant Center status: {exc}"
            statuses = []

    status_ids = {status.get("productId") for status in statuses}
    for status in statuses:
        sku = id_to_sku.get(status.get("productId", ""))
        if not sku:
            variant_id = _variant_id_from_gmc_product_id(status.get("productId", ""))
            for item in variants:
                if item.get("shopifyVariantId") == variant_id:
                    sku = item.get("variantSku")
                    break
        status["_variantSku"] = sku

    for item in variants:
        if item.get("mappingStatus") != "mapped":
            continue
        found_ids = [pid for pid in item.get("gmcProductIds", []) if pid in status_ids]
        item["foundGmcProductIds"] = found_ids
        if not found_ids:
            item["mappingStatus"] = "not_found_in_gmc"
            item["message"] = f"No live GMC productStatus returned for {item['variantSku']}"

    return {
        "parentSku": parent_sku,
        "requestedVariantSkus": exact_skus,
        "channels": _summarize_channels(statuses, variants),
        "issues": _dedupe_issues(statuses),
        "variants": variants,
        "rawStatuses": statuses,
        "error": error,
    }
