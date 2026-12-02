"""Explicit shipping scope approved by the team; unknown IDs stay literal."""

STORES = {
    "se-266132": "Faire",
    "se-275710": "Immediate Apparel",
    "se-273537": "Kos Couture",
    "se-266125": "SHEIN",
    "se-84889": "The Dress Outlet",
    "se-136064": "Wholesale Dress Outlet",
    "se-11265": "se-11265",
}
SHOPIFY_STORES = frozenset({"im", "kos", "tdo", "wdo"})


def included(shipment):
    advanced = shipment.get("advanced_options") or {}
    return str(shipment.get("store_id") or advanced.get("store_id") or "") in STORES
