import sqlite3, json

conn = sqlite3.connect('app.db')
conn.row_factory = sqlite3.Row

# Check product_images for KOS store
kos_images = conn.execute("SELECT DISTINCT store_name FROM product_images").fetchall()
print("All store_names in product_images:", [r['store_name'] for r in kos_images])

# Get some KOS products
kos_prods = conn.execute("SELECT store_name, product_id FROM product_images WHERE store_name = 'KOS' LIMIT 5").fetchall()
print("\nKOS product_ids sample:", [(r['store_name'], r['product_id']) for r in kos_prods])

# Now get product_ids from top orders for KOS customer
rows = conn.execute("SELECT store, shopify_top_orders FROM customer_master WHERE store='KOS' AND shopify_top_orders IS NOT NULL LIMIT 1").fetchall()
for r in rows:
    orders = json.loads(r['shopify_top_orders'])
    if orders:
        o = orders[0]
        print(f"\nOrder: {o.get('order_name')}")
        for p in o.get('products', [])[:3]:
            print(f"  product title: {p.get('title')[:50]}")
            # The image_url is None because _get_image uses product_id from line_items
            # but we stored image_url: None meaning product_id lookup failed
            # Let's check what product_id was used
