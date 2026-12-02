import requests
import pandas as pd
from datetime import datetime, timedelta

# ==========================================
# CONFIG
# ==========================================
API_TOKEN = "Q795oyJOjpkiX52LSBZSidvXkZ3l_P04FbstyAkT10s"
STORE_ID = "63fe76544245bc001e7df1c2"

BASE_URL = "https://api.getredo.com/v2.2"

headers = {
    "Authorization": f"Bearer {API_TOKEN}"
}

# Last 30 days filter
updated_at_min = (
    datetime.utcnow() - timedelta(days=90)
).strftime("%Y-%m-%dT%H:%M:%SZ")

params = {
    "updated_at_min": updated_at_min
}

# ==========================================
# GET RETURNS
# ==========================================
url = f"{BASE_URL}/stores/{STORE_ID}/returns"

all_rows = []

while True:

    response = requests.get(
        url,
        headers=headers,
        params=params
    )

    response.raise_for_status()

    data = response.json()

    orders = data.get("orders", [])

    for order in orders:

        customer = order.get("customer", {})
        email = customer.get("emailAddress")

        order_id = order.get("id")

        for item in order.get("items", []):

            product = item.get("product", {})
            variant = item.get("variant", {})
            price = item.get("price", {})

            all_rows.append({
                "order_id": order_id,
                "customer_email": email,
                "product_name": product.get("name"),
                "product_id": product.get("externalId"),
                "variant_name": variant.get("name"),
                "sku": variant.get("sku"),
                "quantity": item.get("quantity"),
                "price": price.get("amount"),
                "currency": price.get("currency")
            })

    next_page = response.headers.get("X-Page-Next")

    if not next_page:
        break

    headers["X-Page-Continue"] = next_page

# ==========================================
# SAVE CSV
# ==========================================
df = pd.DataFrame(all_rows)

output_file = "redo_return_products.csv"
df.to_csv(output_file, index=False)

print(f"Saved {len(df)} returned products to {output_file}")