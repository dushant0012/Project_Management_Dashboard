"""
ShipStation Issues Queue endpoints.
Serves data from the issues Google Sheet (all 17 columns, 336+ rows).
"""
from __future__ import annotations

import asyncio
from fastapi import APIRouter, Depends

from auth import require_section
from services.warehouse.shipstation_issues_service import get_issues, invalidate_cache, get_order_items

router = APIRouter(prefix="/api/shipping", tags=["shipping"])


@router.get("/issues")
async def get_shipstation_issues(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """
    Return all ShipStation issue orders + summary stats.
    Reads from the Issues Queue Google Sheet.
    Cached 15 min in Redis.

    Response shape:
      {
        orders: [{ priority, store, order_number, status, issue_type,
                   channel, destination, order_items, order_tags,
                   shipping_service, customer_paid, actual_cost,
                   shipping_audit, time_pending, ai_diagnosis,
                   suggested_action, timestamp }],
        summary: { total, p1, p2, by_status, by_store,
                   by_issue_type, by_destination, by_channel,
                   by_audit, last_updated }
      }
    """
    result = await asyncio.to_thread(get_issues)
    return result


@router.get("/issues/{order_number}/items")
async def get_issue_order_items(
    order_number: str,
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """
    Fetch order items + product images from Shopify for a given order number.
    Cached 1 hour in Redis.
    """
    result = await asyncio.to_thread(get_order_items, order_number)
    return result


@router.post("/issues/refresh")
async def refresh_shipstation_issues(
    user: dict = Depends(require_section(['warehouse', 'product_errors'], need_edit=True, need_sub_view={'product_errors': 'can_sub_view_product_errors_oos'})),
):
    """
    Force-clear the Redis cache and re-fetch from the sheet immediately.
    Requires edit permission.
    """
    invalidate_cache()
    result = await asyncio.to_thread(get_issues)
    return {
        "success": True,
        "total": result["summary"]["total"],
        "message": f"Refreshed — {result['summary']['total']} orders loaded from sheet",
    }
