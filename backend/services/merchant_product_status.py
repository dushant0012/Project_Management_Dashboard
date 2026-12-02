"""Read Merchant API v1 statuses in the shape used by product summaries."""

import base64
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from datetime import datetime, timezone

import httplib2
import google_auth_httplib2
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build


DESTINATIONS = {
    "SHOPPING_ADS": "Shopping",
    "FREE_LISTINGS": "SurfacesAcrossGoogle",
    "DISPLAY_ADS": "DisplayAds",
    "LOCAL_INVENTORY_ADS": "LocalInventoryAds",
    "FREE_LOCAL_LISTINGS": "FreeLocalListings",
}


def build_product_details(product_id, statuses, variants, requested_ids, summary):
    """Keep every issue occurrence and offer; summary top-five lists are lossy."""
    variant_map = {str(row["variant_id"]): dict(row) for row in variants}
    offers, issues, channels = [], {}, {}
    for status in statuses:
        offer_id = status["productId"]
        variant_id = offer_id.rsplit("_", 1)[-1]
        feed_label = offer_id.split(":", 3)[2]
        variant = variant_map.get(variant_id, {})
        offer = {
            "offer_id": offer_id, "variant_id": variant_id,
            "sku": variant.get("sku") or "", "title": variant.get("title") or "",
            "feed_label": feed_label, "channels": [],
            "issue_count": len(status.get("itemLevelIssues") or []),
            "last_update": status.get("lastUpdateDate"),
            "expiration": status.get("googleExpirationDate"),
        }
        seen_channels = set()
        for destination in status.get("destinationStatuses", []):
            name = destination.get("reportingContext") or destination.get("destination") or "Unknown"
            if name in seen_channels:
                continue
            seen_channels.add(name)
            states = {state: destination.get(f"{state}Countries") or [] for state in ("approved", "disapproved", "pending")}
            offer["channels"].append({"name": name, **states})
            totals = channels.setdefault(name, {"name": name, "approved": 0, "disapproved": 0, "pending": 0, "unknown": 0, "offers": 0})
            totals["offers"] += 1
            for state, countries in states.items():
                totals[state] += int(bool(countries))
            totals["unknown"] += int(not any(states.values()))
        offers.append(offer)

        for issue in status.get("itemLevelIssues", []):
            key = tuple(str(issue.get(field) or "") for field in ("code", "severity", "description", "detail", "resolution", "documentation", "attributeName"))
            group = issues.setdefault(key, {
                **dict(zip(("code", "severity", "description", "detail", "resolution", "documentation", "attribute"), key)),
                "occurrences": [],
            })
            group["occurrences"].append({
                "offer_id": offer_id, "variant_id": variant_id, "sku": offer["sku"], "title": offer["title"],
                "feed_label": feed_label, "countries": issue.get("applicableCountries") or [],
                "channel": issue.get("reportingContext") or issue.get("destination") or "Unknown",
                "servability": issue.get("servability") or "unknown",
            })
    issue_list = list(issues.values())
    for issue in issue_list:
        issue["count"] = len(issue["occurrences"])
        issue["affected_offers"] = len({row["offer_id"] for row in issue["occurrences"]})
        issue["affected_variants"] = len({row["variant_id"] for row in issue["occurrences"]})
    issue_list.sort(key=lambda issue: (issue["severity"] != "error", -issue["count"], issue["code"]))
    matched = {offer["offer_id"] for offer in offers}
    return {
        "product_id": product_id, "fetched_at": datetime.now(timezone.utc).isoformat(),
        "summary": summary, "issues": issue_list, "offers": offers,
        "channels": sorted(channels.values(), key=lambda row: row["name"]),
        "coverage": {
            "requested_offers": len(requested_ids), "matched_offers": len(offers),
            "requested_variants": len(variant_map), "matched_variants": len({offer["variant_id"] for offer in offers}),
            "feed_labels": sorted({offer_id.split(":", 3)[2] for offer_id in requested_ids}),
            "missing_offers": sorted(set(requested_ids) - matched),
            "without_shopping_status": sum(not any(channel["name"] in ("SHOPPING_ADS", "Shopping") for channel in offer["channels"]) for offer in offers),
        },
    }


def merchant_product_name(merchant_id: str, product_id: str) -> str:
    channel, language, feed_label, offer_id = product_id.split(":", 3)
    identifier = "~".join((["local"] if channel == "local" else []) + [language, feed_label, offer_id])
    encoded = base64.urlsafe_b64encode(identifier.encode()).decode().rstrip("=")
    return f"accounts/{merchant_id}/products/{encoded}"


def normalize_product_status(product_id: str, product: dict) -> dict:
    raw = product.get("productStatus") or {}
    destinations = []
    for destination in raw.get("destinationStatuses", []):
        name = DESTINATIONS.get(destination.get("reportingContext"), destination.get("reportingContext", ""))
        states = [state for state in ("approved", "disapproved", "pending") if destination.get(f"{state}Countries")]
        for state in states or ["unknown"]:
            destinations.append({**destination, "destination": name, "status": state})

    issues = []
    for issue in raw.get("itemLevelIssues", []):
        severity = str(issue.get("severity") or "").upper()
        issues.append({
            **issue,
            "severity": "error" if severity == "DISAPPROVED" else "warning",
            "servability": {"DISAPPROVED": "disapproved", "DEMOTED": "demoted", "NOT_IMPACTED": "unaffected"}.get(severity, "unknown"),
            "destination": DESTINATIONS.get(issue.get("reportingContext"), issue.get("reportingContext", "")),
            "attributeName": issue.get("attribute", ""),
        })
    return {**raw, "productId": product_id, "destinationStatuses": destinations, "itemLevelIssues": issues}


def fetch_product_statuses(merchant_id: str, token_path: Path, product_ids: list[str]) -> list[dict]:
    if not product_ids:
        return []
    credentials = Credentials.from_authorized_user_info(
        json.loads(token_path.read_bytes()), ["https://www.googleapis.com/auth/content"]
    )
    if credentials.expired and credentials.refresh_token:
        credentials.refresh(Request())
        token_path.write_text(credentials.to_json(), encoding="utf-8")
    def make_service():
        http = google_auth_httplib2.AuthorizedHttp(credentials, http=httplib2.Http(timeout=30))
        return build("merchantapi", "products_v1", http=http)

    product_ids = list(dict.fromkeys(product_ids))
    def fetch_chunk(pending):
        # Each worker owns its transport; httplib2 sockets are not thread-safe.
        statuses = []
        service = make_service()
        for attempt in range(3):
            found, failures = {}, {}

            def collect(product_id, product, error):
                if error is not None:
                    # Only a genuine missing offer is an empty result.
                    if getattr(getattr(error, "resp", None), "status", None) != 404:
                        failures[product_id] = error
                else:
                    found[product_id] = normalize_product_status(product_id, product)

            batch = service.new_batch_http_request(callback=collect)
            for product_id in pending:
                batch.add(service.accounts().products().get(
                    name=merchant_product_name(merchant_id, product_id),
                    fields="productStatus",
                ), request_id=product_id)
            try:
                batch.execute()
            except OSError:
                if attempt == 2:
                    raise
                # Discard the failed connection rather than reusing its socket.
                service.close()
                service = make_service()
                time.sleep(2 ** attempt)
                continue
            statuses.extend(found.values())
            if not failures:
                break
            for error in failures.values():
                code = getattr(getattr(error, "resp", None), "status", 0)
                if attempt == 2 or (code != 429 and code < 500):
                    raise error
            pending = list(failures)
            time.sleep(2 ** attempt)
        service.close()
        return statuses

    chunks = [product_ids[start:start + 400] for start in range(0, len(product_ids), 400)]
    with ThreadPoolExecutor(max_workers=2) as executor:
        return [status for chunk in executor.map(fetch_chunk, chunks) for status in chunk]


def iter_product_status_pages(merchant_id: str, token_path: Path, max_products=None):
    """Stream the entire account for scheduled snapshots, following every page token.

    https://developers.google.com/merchant/api/reference/rest/products_v1/accounts.products/list
    Listing avoids hundreds of thousands of individual lookups for absent offers.
    """
    credentials = Credentials.from_authorized_user_info(
        json.loads(token_path.read_bytes()), ["https://www.googleapis.com/auth/content"]
    )
    if credentials.expired and credentials.refresh_token:
        credentials.refresh(Request())
        token_path.write_text(credentials.to_json(), encoding="utf-8")
    http = google_auth_httplib2.AuthorizedHttp(credentials, http=httplib2.Http(timeout=60))
    service = build("merchantapi", "products_v1", http=http)
    token = None
    scanned = 0
    try:
        while True:
            remaining = max_products - scanned if max_products is not None else 1000
            if remaining <= 0:
                break
            response = service.accounts().products().list(
                parent=f"accounts/{merchant_id}", pageSize=min(1000, remaining), pageToken=token,
                fields="nextPageToken,products(offerId,contentLanguage,feedLabel,legacyLocal,productStatus)",
            ).execute(num_retries=3)
            products = response.get("products", [])[:remaining]
            scanned += len(products)
            yield [normalize_product_status(
                f"{'local' if product.get('legacyLocal') else 'online'}:{product['contentLanguage']}:{product['feedLabel']}:{product['offerId']}", product,
            ) for product in products]
            token = response.get("nextPageToken")
            if not token:
                break
    finally:
        service.close()
