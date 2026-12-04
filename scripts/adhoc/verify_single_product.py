import os
import sys
import json
import requests

# Determine paths if run from backend or root
if os.path.exists("services"):
    # Currently in backend directory
    sys.path.append(".")
    os.environ["DB_PATH"] = "app.db"
elif os.path.exists("backend"):
    sys.path.append("backend")
    os.environ["DB_PATH"] = "backend/app.db"
else:
    sys.path.append("..")
    os.environ["DB_PATH"] = "../app.db"

from services.shopify_service import get_creds_with_valid_token

def main():
    if len(sys.argv) < 2:
        print("Usage: python verify_single_product.py <product-handle>")
        sys.exit(1)
        
    handle = sys.argv[1]
    
    print("Obtaining TDO credentials...")
    try:
        # Check store name
        creds = get_creds_with_valid_token("tdo")
        domain = creds["shop_domain"]
        version = creds.get("api_version") or "2024-04"
        token = creds["access_token"]
    except Exception as e:
        print("Failed to load TDO credentials:", e)
        sys.exit(1)
        
    gql_url = f"https://{domain}/admin/api/{version}/graphql.json"
    headers = {"X-Shopify-Access-Token": token, "Content-Type": "application/json"}
    
    query = """
    query($handle: String!) {
      productByHandle(handle: $handle) {
        id
        title
        handle
        metafields(first: 50) {
          edges {
            node {
              namespace
              key
              value
            }
          }
        }
      }
    }
    """
    
    print(f"Fetching product details for handle: '{handle}'...")
    resp = requests.post(gql_url, json={"query": query, "variables": {"handle": handle}}, headers=headers, timeout=20)
    if resp.status_code != 200:
        print("HTTP Error:", resp.status_code, resp.text)
        sys.exit(1)
        
    data = resp.json().get("data", {}).get("productByHandle", {})
    if not data:
        print(f"Product with handle '{handle}' not found in Shopify.")
        sys.exit(1)
        
    print("\n================ Shopify Product Details ================")
    print(f"Product ID:  {data['id'].split('/')[-1]}")
    print(f"Title:       {data['title']}")
    print(f"Handle:      {data['handle']}")
    print(f"Live Link:   https://{domain}/products/{data['handle']}")
    
    print("\n---------------- Available Metafields ----------------")
    metafields = data.get("metafields", {}).get("edges", [])
    review_mfs = []
    other_mfs = []
    
    for edge in metafields:
        node = edge["node"]
        ns = node["namespace"]
        key = node["key"]
        val = node["value"]
        
        is_review = any(x in ns.lower() or x in key.lower() for x in ["review", "rating", "yotpo", "reviewscouk", "judgeme"])
        if is_review:
            review_mfs.append((ns, key, val))
        else:
            other_mfs.append((ns, key, val))
            
    print("[Review App Metafields]")
    if review_mfs:
        for ns, key, val in review_mfs:
            print(f"  * {ns}.{key}: {val}")
    else:
        print("  (None found)")
        
    print("\n[Other Metafields]")
    if other_mfs:
        for ns, key, val in other_mfs[:10]: # limit to top 10
            print(f"  * {ns}.{key}: {val}")
        if len(other_mfs) > 10:
            print(f"  ... and {len(other_mfs) - 10} more.")
    else:
        print("  (None found)")
    print("=========================================================")

if __name__ == "__main__":
    main()
