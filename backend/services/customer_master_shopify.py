"""Small GraphQL queries and strict connection traversal for W List sync."""
from __future__ import annotations

PROFILE_FIELDS = """
    id firstName lastName email phone note createdAt updatedAt
    amountSpent { amount currencyCode } numberOfOrders
    defaultAddress { phone company address1 address2 city province zip country }
"""
CUSTOMERS_QUERY = """
query CustomerMasterPage($first: Int!, $after: String) {
  customers(first: $first, after: $after, sortKey: ID) {
    pageInfo { hasNextPage endCursor }
    edges { node { """ + PROFILE_FIELDS + """ } }
  }
}
"""
ORDER_PROBES_QUERY = """
query CustomerOrderProbes($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Customer {
      id
      orders(first: 1, sortKey: CREATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor } edges { node { id } }
      }
    }
  }
}
"""
LINE_FIELDS = """
    id title variantTitle sku quantity image { url }
    discountedUnitPriceAfterAllDiscountsSet {
      shopMoney { amount currencyCode } presentmentMoney { amount currencyCode }
    }
    originalUnitPriceSet {
      shopMoney { amount currencyCode } presentmentMoney { amount currencyCode }
    }
    product { id } variant { id product { id } }
"""
ORDERS_QUERY = """
query CustomerOrders($id: ID!, $first: Int!, $after: String) {
  customer(id: $id) {
    orders(first: $first, after: $after, sortKey: ID) {
      pageInfo { hasNextPage endCursor }
      edges { node {
        id name createdAt displayFinancialStatus test
        phone shippingAddress { phone } billingAddress { phone }
        netPaymentSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        totalReceivedSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        totalRefundedSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        currentTotalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        transactions { kind status amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } } }
        lineItems(first: 10) {
          pageInfo { hasNextPage endCursor }
          edges { node { """ + LINE_FIELDS + """ } }
        }
      } }
    }
  }
}
"""
LINES_QUERY = """
query CustomerOrderLines($id: ID!, $after: String) {
  order(id: $id) {
    lineItems(first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      edges { node { """ + LINE_FIELDS + """ } }
    }
  }
}
"""


def connection_nodes(fetch_page, initial=None):
    """Yield every node, rejecting truncation and non-advancing cursor cycles."""
    cursor = None
    cursors = set()
    node_ids = set()
    while True:
        page = initial if initial is not None else fetch_page(cursor)
        initial = None
        if not isinstance(page, dict) or not isinstance(page.get("edges"), list):
            raise ValueError("Missing GraphQL connection")
        info = page.get("pageInfo") or {}
        if not isinstance(info.get("hasNextPage"), bool):
            raise ValueError("Missing GraphQL pagination metadata")
        edges = page["edges"]
        for edge in edges:
            node = edge.get("node") or {}
            node_id = node.get("id")
            if not node_id or node_id in node_ids:
                raise ValueError("Missing or duplicate source ID in GraphQL pagination; retry snapshot")
            node_ids.add(node_id)
            yield node
        if info["hasNextPage"] is False:
            return
        cursor = info.get("endCursor")
        if not edges or not cursor or cursor in cursors:
            raise ValueError("GraphQL pagination did not advance")
        cursors.add(cursor)


def customers(graphql):
    profiles = list(connection_nodes(lambda cursor: graphql(
        CUSTOMERS_QUERY, {"first": 50, "after": cursor}
    ).get("customers")))
    # Order access is independent of customer access. A denied or failed probe
    # must not discard successfully paginated customer profiles. A probe also
    # catches orders that have arrived before numberOfOrders updates.
    for start in range(0, len(profiles), 50):
        batch = profiles[start:start + 50]
        try:
            nodes = graphql(ORDER_PROBES_QUERY, {"ids": [p["id"] for p in batch]}).get("nodes")
            if not isinstance(nodes, list):
                raise ValueError("Missing order probes")
            by_id = {node["id"]: node for node in nodes if isinstance(node, dict) and node.get("id")}
            if len(by_id) != len(batch) or set(by_id) != {p["id"] for p in batch}:
                raise ValueError("Incomplete order probes")
            for profile in batch:
                profile["orders"] = by_id[profile["id"]].get("orders")
        except Exception:
            for profile in batch:
                profile.pop("orders", None)
                profile["_orders_error"] = "Shopify order access or request failed; verify permissions and retry sync"
    return profiles


def customer_orders(graphql, customer_id: str):
    orders = list(connection_nodes(lambda cursor: (graphql(
        ORDERS_QUERY, {"id": customer_id, "first": 5, "after": cursor}
    ).get("customer") or {}).get("orders")))
    for order in orders:
        initial = order.get("lineItems")
        lines = list(connection_nodes(lambda cursor: (graphql(
            LINES_QUERY, {"id": order["id"], "after": cursor}
        ).get("order") or {}).get("lineItems"), initial=initial))
        order["lineItems"] = {"edges": [{"node": line} for line in lines]}
    return sorted(orders, key=lambda order: (order.get("createdAt") or "", order["id"]), reverse=True)
