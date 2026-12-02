"""Parse the two supported Return Analysis workbook view metrics by column name."""

from typing import Any

_COLUMNS = [
    ("Vendor", "vendor"), ("Style Number", "style_number"), ("Product", "product"),
    ("Shopify Listing", "shopify_listing"), ("Sold", "sold"), ("Returned", "returned"),
    ("Return Rate %", "return_rate"), ("Sales", "sales"), ("Refunded", "refunded"),
    ("Refunded %", "refunded_percent"), ("GA4 Page Views", "ga4_page_views"),
    ("GA4 Purchases", "ga4_purchases"), ("Product Conversion %", "product_conversion"),
    ("Refunded Orders", "refunded_orders"), ("Refunded Order #s", "refunded_order_numbers"),
    ("Partial Refund / Fee Kept Orders", "fee_kept_orders"), ("Fee Kept $", "fee_kept_amount"),
    ("Fee Kept Order #s", "fee_kept_order_numbers"),
    ("Gift Card/Store Credit Refund Orders", "gift_card_refund_orders"),
    ("GC/SC Refund Order #s", "gift_card_order_numbers"),
]
_TEXT_FIELDS = {"vendor", "style_number", "product", "shopify_listing", "refunded_order_numbers", "fee_kept_order_numbers", "gift_card_order_numbers"}


def _normalized(header: str) -> str:
    return " ".join(header.split()).casefold()


def parse_return_analysis(values: list[list[Any]]) -> dict[str, Any]:
    headers = [str(value).strip() for value in (values[0] if values else [])][:20]
    fields = {_normalized(label): key for label, key in _COLUMNS}
    fields[_normalized("GA4 Item Views (itemsViewed)")] = "ga4_page_views"
    positions: dict[str, int] = {}
    for index, header in enumerate(headers):
        field = fields.get(_normalized(header))
        if field is None or field in positions:
            raise ValueError("Invalid Return Analysis columns")
        positions[field] = index
    if len(positions) != len(_COLUMNS):
        raise ValueError("Missing Return Analysis columns")

    def number(value: Any) -> float:
        raw = str(value or "").strip().replace(",", "").replace("$", "").replace("%", "")
        try:
            return float(raw)
        except (TypeError, ValueError):
            return 0.0

    rows = []
    for index, source in enumerate(values[1:], start=2):
        row = list(source) + [""] * (20 - len(source))
        if not any(str(value).strip() for value in row[:20]):
            continue
        rows.append({"sheet_row": index, **{
            field: str(row[position]).strip() if field in _TEXT_FIELDS else number(row[position])
            for field, position in positions.items()
        }})
    # Keep the numeric API key for existing clients; identify the source metric explicitly.
    views_label = "GA4 Page Views" if _normalized(headers[positions["ga4_page_views"]]) == _normalized("GA4 Page Views") else "GA4 Item Views"
    return {"headers": headers, "rows": rows, "ga4_views_label": views_label}
