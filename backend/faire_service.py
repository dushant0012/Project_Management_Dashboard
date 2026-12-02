"""Small client for reading Faire orders, products, inventory, and SKU sales."""

from __future__ import annotations

import os
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable, Iterator, Sequence

import requests
from dotenv import load_dotenv


FAIRE_BASE_URL = "https://www.faire.com/external-api/v2"
DEFAULT_TIMEOUT_SECONDS = 30

# Load .env from backend/ first, then project root. Existing environment
# variables remain higher priority unless they are blank.
_BACKEND_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _BACKEND_DIR.parent
for _env_path in (_BACKEND_DIR / ".env", _PROJECT_ROOT / ".env"):
    if _env_path.exists():
        load_dotenv(_env_path)
        break


def normalize_sku(sku: str | None) -> str:
    """Remove a leading DD prefix for display and sales aggregation."""
    cleaned = (sku or "").strip()
    if cleaned[:2].upper() == "DD":
        return cleaned[2:]
    return cleaned


def fetch_faire_sold_items(created_at_min: str, accounts=None) -> list[dict]:
    """Read both Faire accounts completely before returning normalized sold lines.

    Canceled orders/items are excluded; returns are not deducted.
    Failure propagates so callers cannot publish a partial combined total.
    """
    if accounts is None:
        from dotenv import dotenv_values
        values = {}
        for path in (_PROJECT_ROOT / ".env", _BACKEND_DIR / ".env"):
            if path.exists():
                values.update({k: v for k, v in dotenv_values(path).items() if v})
        values.update({k: v for k, v in os.environ.items() if v})
        accounts = []
        for label, prefix in (("FAIRE", "FAIRE"), ("FAIRE_IM", "FAIRE_IM")):
            token = next((values.get(prefix + suffix) for suffix in
                          ("_ACCESS_TOKEN", "_API_KEY", "_TOKEN")
                          if values.get(prefix + suffix)), None)
            accounts.append((label, token))
    items = []
    for label, token in accounts:
        if not token:
            raise ValueError(f"Missing credentials for {label}")
        orders = FaireService(access_token=token).get_orders(created_at_min=created_at_min)
        for order in orders:
            date = str(order.get("created_at") or "")[:10]
            if not date or date < created_at_min[:10]:
                continue
            for item in order.get("items", []):
                if str(item.get("state") or "").upper() == "CANCELED":
                    continue
                sku = normalize_sku(item.get("sku"))
                qty = int(item.get("quantity") or 0)
                if sku and qty > 0:
                    items.append({"sku": sku, "quantity": qty, "date": date,
                                  "store_name": label})
    return items


def _chunks(values: Sequence[str], size: int) -> Iterator[Sequence[str]]:
    for index in range(0, len(values), size):
        yield values[index : index + size]


class FaireService:
    def __init__(
        self,
        access_token: str | None = None,
        *,
        base_url: str = FAIRE_BASE_URL,
        timeout: int = DEFAULT_TIMEOUT_SECONDS,
        session: requests.Session | None = None,
    ) -> None:
        self.access_token = (
            access_token
            or os.getenv("FAIRE_ACCESS_TOKEN")
            or os.getenv("FAIRE_API_KEY")
            or os.getenv("FAIRE_TOKEN")
        )
        if not self.access_token:
            for _env_path in (_BACKEND_DIR / ".env", _PROJECT_ROOT / ".env"):
                if _env_path.exists():
                    load_dotenv(_env_path, override=True)
                    self.access_token = (
                        os.getenv("FAIRE_ACCESS_TOKEN")
                        or os.getenv("FAIRE_API_KEY")
                        or os.getenv("FAIRE_TOKEN")
                    )
                    if self.access_token:
                        break
        if not self.access_token:
            raise ValueError(
                "Faire access token is required. Pass access_token or set "
                "FAIRE_ACCESS_TOKEN, FAIRE_API_KEY, or FAIRE_TOKEN."
            )

        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = session or requests.Session()
        self.session.headers.update(
            {
                "X-FAIRE-ACCESS-TOKEN": self.access_token,
                "Accept": "application/json",
            }
        )

    def _get(
        self,
        path: str,
        *,
        params: list[tuple[str, Any]] | dict[str, Any] | None = None,
    ) -> Any:
        response = self.session.get(
            f"{self.base_url}/{path.lstrip('/')}",
            params=params,
            timeout=self.timeout,
        )
        response.raise_for_status()
        return response.json()

    def _patch(self, path: str, *, json_body: dict[str, Any]) -> Any:
        response = self.session.patch(
            f"{self.base_url}/{path.lstrip('/')}",
            json=json_body,
            timeout=self.timeout,
        )
        response.raise_for_status()
        if not response.content:
            return {}
        return response.json()

    def get_brand_profile(self) -> dict[str, Any]:
        """Return the Faire brand profile associated with the access token."""
        return self._get("brands/profile")

    def get_orders(
        self,
        *,
        created_at_min: str | None = None,
        updated_at_min: str | None = None,
        excluded_states: Iterable[str] = ("CANCELED",),
    ) -> list[dict[str, Any]]:
        """Return all matching orders using Faire cursor pagination."""
        params: dict[str, Any] = {"limit": 50}
        if created_at_min:
            params["created_at_min"] = created_at_min
        if updated_at_min:
            params["updated_at_min"] = updated_at_min

        orders = self._get_all_pages("orders", "orders", params)
        excluded = {state.upper() for state in excluded_states}
        return [
            order
            for order in orders
            if str(order.get("state", "")).upper() not in excluded
        ]

    def get_order(self, order_id: str) -> dict[str, Any]:
        """Return one exact Faire order by its ID."""
        if not order_id.strip():
            raise ValueError("order_id is required")
        return self._get(f"orders/{order_id.strip()}")

    def get_products(
        self,
        *,
        updated_at_min: str | None = None,
        include_deleted: bool = False,
    ) -> list[dict[str, Any]]:
        """Return all matching products, including their variants."""
        params: dict[str, Any] = {"limit": 50}
        if updated_at_min:
            params["updated_at_min"] = updated_at_min
        products = self._get_all_pages("products", "products", params)
        if include_deleted:
            return products
        return [product for product in products if not product.get("deleted") and str(product.get("lifecycle_state") or "").upper() != "DELETED"]

    def update_prices_by_variant_ids(
        self,
        variant_ids: Iterable[str],
        *,
        wholesale_price: float,
        retail_price: float | None = None,
    ) -> dict[str, Any]:
        unique_variant_ids = list(dict.fromkeys(str(v).strip() for v in variant_ids if str(v).strip()))
        if not unique_variant_ids:
            raise ValueError("At least one Faire product variant ID is required")

        retail = retail_price if retail_price is not None else wholesale_price * 2
        results: list[Any] = []
        for batch in _chunks(unique_variant_ids, 100):
            body = {
                "prices": [
                    {
                        "product_variant_id": variant_id,
                        "wholesale_price": {"amount": f"{wholesale_price:.2f}", "currency": "USD"},
                        "retail_price": {"amount": f"{retail:.2f}", "currency": "USD"},
                    }
                    for variant_id in batch
                ]
            }
            results.append(self._patch("product-prices/by-product-variant-ids", json_body=body))

        return {"updated": len(unique_variant_ids), "responses": results}

    def _get_all_pages(
        self,
        path: str,
        collection_key: str,
        initial_params: dict[str, Any],
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        params = dict(initial_params)
        page = 1

        while True:
            payload = self._get(path, params=params)
            page_results = payload.get(collection_key, [])
            results.extend(page_results)

            cursor = payload.get("cursor")
            if cursor:
                # Cursor pagination cannot be combined with most filters.
                params = {"limit": initial_params["limit"], "cursor": cursor}
            elif len(page_results) >= initial_params["limit"]:
                page += 1
                params = {**initial_params, "page": page}
            else:
                break

        return results

    def get_inventory_by_skus(
        self,
        skus: Iterable[str],
        *,
        batch_size: int = 50,
    ) -> dict[str, Any]:
        """Return inventory indexed by the exact Faire SKU."""
        unique_skus = list(dict.fromkeys(sku for sku in skus if sku))
        inventory: dict[str, Any] = {}

        for batch in _chunks(unique_skus, batch_size):
            params = [("skus", sku) for sku in batch]
            inventory.update(self._get("product-inventory/by-skus", params=params))

        return inventory

    def get_variants_by_sku(self) -> dict[str, dict[str, Any]]:
        """Flatten products into variants indexed by normalized display SKU."""
        variants: dict[str, dict[str, Any]] = {}
        for product in self.get_products():
            for variant in product.get("variants", []):
                raw_sku = variant.get("sku")
                display_sku = normalize_sku(raw_sku)
                if not display_sku:
                    continue
                variants[display_sku] = {
                    **variant,
                    "raw_sku": raw_sku,
                    "display_sku": display_sku,
                    "product_id": variant.get("product_id") or product.get("id"),
                    "product_name": product.get("name"),
                }
        return variants

    def get_total_sold_by_sku(
        self,
        *,
        created_at_min: str | None = None,
        updated_at_min: str | None = None,
        excluded_order_states: Iterable[str] = ("CANCELED",),
        excluded_item_states: Iterable[str] = ("CANCELED",),
    ) -> list[dict[str, Any]]:
        """
        Aggregate ordered physical units by normalized SKU.

        A leading DD is removed before grouping, so DD1287-Royal-18 and
        1287-Royal-18 are reported together as 1287-Royal-18.
        """
        orders = self.get_orders(
            created_at_min=created_at_min,
            updated_at_min=updated_at_min,
            excluded_states=excluded_order_states,
        )
        return self.calculate_total_sold_by_sku(
            orders,
            excluded_item_states=excluded_item_states,
        )

    @staticmethod
    def calculate_total_sold_by_sku(
        orders: Iterable[dict[str, Any]],
        *,
        excluded_item_states: Iterable[str] = ("CANCELED",),
    ) -> list[dict[str, Any]]:
        """Aggregate already-fetched orders, useful for validation and reporting."""
        excluded_items = {state.upper() for state in excluded_item_states}
        totals: dict[str, int] = defaultdict(int)
        raw_skus: dict[str, set[str]] = defaultdict(set)

        for order in orders:
            for item in order.get("items", []):
                if str(item.get("state", "")).upper() in excluded_items:
                    continue

                raw_sku = str(item.get("sku") or "").strip()
                display_sku = normalize_sku(raw_sku)
                if not display_sku:
                    continue

                totals[display_sku] += int(item.get("quantity") or 0)
                raw_skus[display_sku].add(raw_sku)

        return sorted(
            (
                {
                    "sku": sku,
                    "total_sold": total,
                    "source_skus": sorted(raw_skus[sku]),
                }
                for sku, total in totals.items()
            ),
            key=lambda row: (-row["total_sold"], row["sku"]),
        )
