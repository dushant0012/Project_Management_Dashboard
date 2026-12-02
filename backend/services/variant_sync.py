"""
Variant & image sync — on-demand per-product fetch from Shopify REST API.
Called when a product card is opened and no cached data exists.
"""
import re
from datetime import datetime, timezone

from database import get_db

SIZE_ORDER = [
    "XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL",
    "0", "2", "4", "6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "26",
    "0P", "2P", "4P", "6P", "8P", "10P", "12P", "14P", "16P",
    "0W", "2W", "4W", "6W", "8W", "10W", "12W", "14W", "16W", "18W",
    "20W", "22W", "24W", "26W",
]
SIZE_MAP = {s: i for i, s in enumerate(SIZE_ORDER)}


# ── Helpers ───────────────────────────────────────────────────

def _tracked_quantity(variant: dict) -> int | None:
    """A variant's stock, or None when Shopify does not count it.

    An untracked variant still reports `inventory_quantity: 0`, so storing that
    number makes an always-available style read as sold out. The predicate lives
    in routes/products.py alongside the live-inventory reader; it is imported
    here so the two writers of this column cannot drift apart.
    """
    from routes.products import _variant_is_tracked

    if not _variant_is_tracked(variant):
        return None
    try:
        return int(variant.get("inventory_quantity") or 0)
    except (TypeError, ValueError):
        return None


def sort_sizes(sizes: list[str]) -> list[str]:
    return sorted(sizes, key=lambda s: SIZE_MAP.get(s, 999))


def _extract_product_id(admin_link: str) -> str | None:
    """Extract numeric product ID from admin link."""
    match = re.search(r"/products/(\d+)", admin_link)
    if match:
        return match.group(1)
    for part in admin_link.split("/"):
        if part.isdigit() and len(part) > 8:
            return part
    return None


# ── Single-product sync via REST API (on-demand) ─────────────

def sync_variants_for_product(store_name: str, product_id: str) -> int:
    """Fetch variants + images for ONE product from Shopify REST API and store in DB."""
    from services.shopify_service import _shopify_get

    try:
        data = _shopify_get(store_name, f"products/{product_id}.json")
        product = data.get("product", {})
    except Exception as e:
        print(f"[VariantSync] ⚠ Failed to fetch product {product_id} from {store_name}: {e}")
        return 0

    variants = product.get("variants", [])
    images = product.get("images", [])
    variant_image_map: dict[str, str] = {}
    for img in images:
        image_id = str(img.get("id") or "")
        if not image_id:
            continue
        for variant_id in img.get("variant_ids") or []:
            variant_image_map[str(variant_id)] = image_id
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    sname = store_name.upper()

    color_key = "option1"
    size_key = "option2"
    for opt in product.get("options", []):
        opt_name = (opt.get("name") or "").strip().lower()
        pos = opt.get("position")
        if pos in (1, 2, 3):
            if "color" in opt_name or "colour" in opt_name:
                color_key = f"option{pos}"
            elif "size" in opt_name:
                size_key = f"option{pos}"

    with get_db() as conn:
        for v in variants:
            sku = v.get("sku") or ""
            # Extract style_number from SKU (first part before dash)
            parts = sku.rsplit("-", 2)
            style_number = parts[0].strip() if len(parts) >= 2 else sku.strip()
            color = v.get(color_key) or v.get("option1") or ""
            size = v.get(size_key) or v.get("option2") or ""
            opt1 = v.get("option1") or ""
            opt2 = v.get("option2") or ""
            opt3 = v.get("option3") or ""
            image_id = str(v.get("image_id") or variant_image_map.get(str(v.get("id"))) or "")
            inventory_item_id = str(v.get("inventory_item_id") or "")

            conn.execute("""
                INSERT INTO product_variants
                    (store_name, product_id, variant_id, image_id, inventory_item_id, sku, style_number,
                     title, color, size, option1, option2, option3,
                     price, compare_at_price, inventory_quantity, updated_at)
                VALUES (?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,?,?)
                ON CONFLICT(variant_id) DO UPDATE SET
                    image_id=excluded.image_id,
                    inventory_item_id=CASE
                        WHEN excluded.inventory_item_id != '' THEN excluded.inventory_item_id
                        ELSE product_variants.inventory_item_id
                    END,
                    sku=excluded.sku, style_number=excluded.style_number,
                    title=excluded.title, color=excluded.color, size=excluded.size,
                    option1=excluded.option1, option2=excluded.option2,
                    option3=excluded.option3,
                    price=excluded.price, compare_at_price=excluded.compare_at_price,
                    inventory_quantity=excluded.inventory_quantity,
                    updated_at=excluded.updated_at
            """, (
                sname, str(product_id), str(v["id"]), image_id, inventory_item_id,
                sku, style_number,
                v.get("title", ""), color, size,
                opt1, opt2, opt3,
                str(v.get("price", "")),
                str(v.get("compare_at_price", "") or ""),
                # NULL when Shopify does not track this variant's stock. The
                # SECOND writer of this column — the live-inventory refresh in
                # routes/products.py is the other — and both must agree, or an
                # untracked variant's 0 would come back through whichever sync
                # ran last. One shared predicate, imported rather than restated.
                _tracked_quantity(v), now,
            ))

        # Variants Shopify no longer has, for THIS product in THIS store. The
        # same reconciliation the live-inventory refresh does: without it a
        # deleted variant keeps its last quantity here and goes on being counted
        # into its style's stock. Scoped, and only after a successful fetch —
        # `variants` is empty on failure, and an empty list deletes nothing.
        seen = [str(v["id"]) for v in variants if v.get("id")]
        if seen:
            conn.execute(
                f"""DELETE FROM product_variants
                     WHERE store_name = ? AND product_id = ?
                       AND variant_id NOT IN ({",".join("?" * len(seen))})""",
                (sname, str(product_id), *seen),
            )

        for img in images:
            conn.execute("""
                INSERT INTO product_images
                    (store_name, product_id, image_id, src, alt, position, updated_at)
                VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(image_id) DO UPDATE SET
                    src=excluded.src, alt=excluded.alt,
                    position=excluded.position, updated_at=excluded.updated_at
            """, (
                sname, str(product_id), str(img["id"]),
                img.get("src", ""), img.get("alt", ""),
                img.get("position", 1), now,
            ))

    return len(variants)


def get_variants_for_product(product_id: str) -> list[dict]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM product_variants WHERE product_id = ? ORDER BY color, size",
            (product_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_images_for_product(product_id: str) -> list[dict]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM product_images WHERE product_id = ? ORDER BY position",
            (product_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_variants_by_style(style_number: str) -> list[dict]:
    """Get all variants for a style number."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM product_variants WHERE style_number = ? ORDER BY store_name, color, size",
            (style_number,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_images_by_style(style_number: str) -> list[dict]:
    """Get images for a style number (via product_id join)."""
    with get_db() as conn:
        rows = conn.execute(
            """SELECT DISTINCT pi.* FROM product_images pi
               JOIN product_variants pv ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name
               WHERE pv.style_number = ?
               ORDER BY pi.position""",
            (style_number,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_first_image_for_products(style_numbers: list[str]) -> dict[str, str]:
    """Batch-get first image URL for a list of style numbers. Returns {style: url}."""
    if not style_numbers:
        return {}

    placeholders = ",".join("?" for _ in style_numbers)
    with get_db() as conn:
        rows = conn.execute(f"""
            SELECT pv.style_number, pi.src
            FROM product_images pi
            JOIN product_variants pv ON pi.product_id = pv.product_id AND pi.store_name = pv.store_name
            WHERE pv.style_number IN ({placeholders})
              AND pi.position <= 1
              AND pi.src IS NOT NULL AND pi.src != ''
            GROUP BY pv.style_number
        """, style_numbers).fetchall()
    return {r["style_number"]: r["src"] for r in rows}


def get_sku_analysis() -> dict:
    """Analyze SKU data to find best colors and sizes based on units sold.
    Uses dashboard table from data.db for sales data, product_variants for color/size."""
    with get_db() as conn:
        # Try joining with product_cache first (populated from data.db sync)
        rows = conn.execute("""
            SELECT pv.color, pv.size, pv.sku,
                   pv.inventory_quantity, pc.units_sold_90d, pc.style_number
            FROM product_variants pv
            JOIN product_cache pc ON pv.style_number = pc.style_number
            WHERE (pv.color IS NOT NULL AND pv.color != '')
               OR (pv.size IS NOT NULL AND pv.size != '')
        """).fetchall()

    color_sales: dict[str, int] = {}
    size_sales: dict[str, int] = {}
    color_inventory: dict[str, int] = {}
    size_inventory: dict[str, int] = {}

    for r in rows:
        color = r["color"] or "Unknown"
        size = r["size"] or "Unknown"
        sold = r["units_sold_90d"] or 0
        inv = r["inventory_quantity"] or 0

        if color and color != "Unknown" and color != "Default Title":
            color_sales[color] = color_sales.get(color, 0) + sold
            color_inventory[color] = color_inventory.get(color, 0) + inv

        if size and size != "Unknown" and size != "Default Title":
            size_sales[size] = size_sales.get(size, 0) + sold
            size_inventory[size] = size_inventory.get(size, 0) + inv

    best_colors = sorted(
        [{"color": k, "units_sold": v, "inventory": color_inventory.get(k, 0)}
         for k, v in color_sales.items()],
        key=lambda x: x["units_sold"], reverse=True,
    )[:20]

    best_sizes = sorted(
        [{"size": k, "units_sold": v, "inventory": size_inventory.get(k, 0)}
         for k, v in size_sales.items()],
        key=lambda x: x["units_sold"], reverse=True,
    )[:20]

    return {
        "best_colors": best_colors,
        "best_sizes": best_sizes,
        "total_colors": len(color_sales),
        "total_sizes": len(size_sales),
    }


def resolve_store_from_shop_domain(shop_domain: str) -> str | None:
    """Map X-Shopify-Shop-Domain to a local store name (TDO/WDO/KOS/IM)."""
    domain = (shop_domain or "").strip().lower()
    if not domain:
        return None
    if "." not in domain:
        domain = f"{domain}.myshopify.com"

    from config import settings

    alias = (settings.SHOPIFY_WEBHOOK_DOMAIN_ALIASES or {}).get(domain)
    if alias:
        return alias
    # Also allow bare shop name keys in the alias map.
    bare = domain.removesuffix(".myshopify.com")
    alias = (settings.SHOPIFY_WEBHOOK_DOMAIN_ALIASES or {}).get(bare)
    if alias:
        return alias

    from services.shopify_service import get_store_creds

    for store_name in ("TDO", "WDO", "KOS", "IM"):
        try:
            creds = get_store_creds(store_name)
        except Exception:
            continue
        cred_domain = str(creds.get("shop_domain") or "").strip().lower()
        if not cred_domain:
            continue
        if cred_domain == domain:
            return store_name
        if cred_domain.removesuffix(".myshopify.com") == domain.removesuffix(".myshopify.com"):
            return store_name
    return None
