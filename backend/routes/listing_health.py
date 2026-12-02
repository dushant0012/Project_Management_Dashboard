from typing import Optional
from datetime import datetime, timezone
from pydantic import BaseModel
from fastapi import APIRouter, Depends, Query, HTTPException, BackgroundTasks
from auth import check_section_access, require_section
from services.dashboard_features import enforce_dashboard_feature
from services.listing_health_service import fetch_product_listing_health
from services.listing_health_gmc_service import fetch_listing_health_gmc_status
from database import get_db, get_user_db, resolve_user_identities, resolve_user_names
from email_utils import send_work_order_assignment_email
from config import settings

router = APIRouter(prefix="/api/products", tags=["Listing Health"])


def _require_listing_health(key: str, *, need_edit: bool = False):
    base = require_section(
        ["products", "product_errors"], need_edit=need_edit,
        need_sub_view={"products": "can_sub_view_products_issues", "product_errors": "can_sub_view_product_errors_listing"},
    )

    def checker(user: dict = Depends(base)):
        # Listing Health is only mounted in Product Errors. The Products
        # Issues/edit alternative retains its original authority prerequisite,
        # but cannot substitute for this UI's legacy tab and feature grants.
        if not check_section_access(user, "product_errors", need_sub_view="can_sub_view_product_errors_listing"):
            raise HTTPException(status_code=403, detail="Product Errors Listing access required")
        enforce_dashboard_feature(user, "product_errors", key)
        return user
    return checker


class ListingHealthGMCStatusRequest(BaseModel):
    parentSku: str
    variantSkus: list[str]


class ListingHealthAssignRequest(BaseModel):
    parentSku: str
    userId: Optional[int] = None
    productTitle: str
    vendor: str
    issues: list[dict]
    health: str


@router.get("/listing-health")
def get_listing_health(
    force_refresh: bool = Query(False),
    user: dict = Depends(_require_listing_health("can_feature_pe_listing_health"))
):
    """
    Get aggregated product listing health status and raw issues from Google Sheets.
    Enriched with current assignee mapping from Work Orders database.
    """
    if force_refresh:
        enforce_dashboard_feature(user, "product_errors", "can_feature_pe_listing_health_refresh")
    data = fetch_product_listing_health(force_refresh=force_refresh)
    
    # Fetch all assigned work orders for Listing Health
    try:
        with get_db() as conn:
            rows = conn.execute("""
                SELECT w.imported_from, wa.user_id
                FROM work_orders w
                JOIN work_order_assignees wa ON w.sqlid = wa.work_order_id
                WHERE w.imported_from LIKE 'listing-health:%' AND w.is_archived = 0
            """).fetchall()
            user_ids = {r["user_id"] for r in rows}
    except Exception as e:
        print(f"[ListingHealth] Failed to query assignees: {e}")
        rows = []
        user_ids = set()

    names = resolve_user_names(user_ids)

    assignee_map = {}
    for r in rows:
        imp = r["imported_from"]
        parts = imp.split(":", 1)
        if len(parts) == 2:
            parent_sku = parts[1]
            assignee_map[parent_sku] = {
                "id": r["user_id"],
                "name": names.get(r["user_id"], "")
            }
            
    # Attach assignee info to each product
    if "products" in data:
        for p in data["products"]:
            p["assignee"] = assignee_map.get(p["sku"])
            
    return data


@router.post("/listing-health/gmc-status")
def get_listing_health_gmc_status(
    payload: ListingHealthGMCStatusRequest,
    user: dict = Depends(_require_listing_health("can_feature_pe_listing_health_gmc"))
):
    """
    Resolve exact Issues-sheet variant SKUs to Shopify variant IDs, then fetch
    current live Google Merchant Center product statuses for those variants.
    """
    return fetch_listing_health_gmc_status(
        parent_sku=payload.parentSku,
        variant_skus=payload.variantSkus,
    )


@router.get("/listing-health/users")
def get_listing_health_users(
    user: dict = Depends(_require_listing_health("can_feature_pe_listing_health_assignment"))
):
    """
    Get all active dashboard users for task assignment.
    """
    try:
        with get_user_db() as conn:
            rows = conn.execute(
                "SELECT id, name, role FROM users_data WHERE is_active = 1 OR is_active IS NULL ORDER BY name"
            ).fetchall()
        return [{"id": r["id"], "name": r["name"], "role": r["role"]} for r in rows]
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch users: {e}")


@router.post("/listing-health/assign")
def assign_listing_health(
    payload: ListingHealthAssignRequest,
    background_tasks: BackgroundTasks,
    user: dict = Depends(_require_listing_health("can_feature_pe_listing_health_assign", need_edit=True))
):
    """
    Assign product listing health issues to a user. Creates or updates a Work Order
    keyed by parent SKU. If assigned to None/null, clears assignees from the Work Order.
    """
    import_ref = f"listing-health:{payload.parentSku}"
    now = datetime.now(timezone.utc).isoformat()
    
    # Map health to priority
    priority_map = {
        "critical": "high",
        "attention": "medium",
        "healthy": "low",
        "notchecked": "low"
    }
    priority = priority_map.get(payload.health.lower(), "medium")
    
    # Format description with issue details and variants
    desc_lines = [
        f"Parent SKU: {payload.parentSku}",
        f"Vendor: {payload.vendor}",
        "",
        "Issues Detected:"
    ]
    for issue in payload.issues:
        desc_lines.append(f"- {issue.get('name')} (Source: {issue.get('source')}, Priority: {issue.get('priority')})")
        if issue.get("current") or issue.get("expected"):
            desc_lines.append(f"  Current: {issue.get('current')} | Expected: {issue.get('expected')}")
        if issue.get("variant_skus"):
            desc_lines.append(f"  Affected Variants: {', '.join(issue.get('variant_skus', []))}")
            
    description = "\n".join(desc_lines)
    title = f"Google Listing Health — {payload.productTitle}"
    
    try:
        with get_db() as conn:
            cursor = conn.cursor()
            
            # Check for existing Work Order
            wo = cursor.execute(
                "SELECT sqlid, display_id FROM work_orders WHERE imported_from = ?",
                (import_ref,)
            ).fetchone()
            
            if wo:
                wo_id = wo["sqlid"]
                display_id = wo["display_id"]
                
                # Update title, description, priority, updated_at
                cursor.execute(
                    """
                    UPDATE work_orders 
                    SET title = ?, description = ?, priority = ?, updated_at = ? 
                    WHERE sqlid = ?
                    """,
                    (title, description, priority, now, wo_id)
                )
                
                # Fetch old assignees
                old_assignees = set(
                    r["user_id"] for r in cursor.execute(
                        "SELECT user_id FROM work_order_assignees WHERE work_order_id = ?",
                        (wo_id,)
                    ).fetchall()
                )
                
                cursor.execute("DELETE FROM work_order_assignees WHERE work_order_id = ?", (wo_id,))
                
                if payload.userId is not None:
                    cursor.execute(
                        "INSERT INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)",
                        (wo_id, payload.userId)
                    )
                    
                    if payload.userId not in old_assignees:
                        cursor.execute(
                            "INSERT INTO notifications (user_id, work_order_id, type, message, created_at) VALUES (?,?,?,?,?)",
                            (payload.userId, wo_id, "assigned", f"You have been assigned to {display_id}: {title}", datetime.utcnow().isoformat())
                        )
                        
# Send email
                    assignee_user = resolve_user_identities([payload.userId]).get(payload.userId)
                    if assignee_user:
                            dept_name = None
                            if assignee_user["department_id"]:
                                dept_row = cursor.execute(
                                    "SELECT name FROM departments WHERE id = ?",
                                    (assignee_user["department_id"],)
                                ).fetchone()
                                if dept_row:
                                    dept_name = dept_row["name"]
                            try:
                                background_tasks.add_task(
                                    send_work_order_assignment_email,
                                    to_email=assignee_user["email"],
                                    to_name=assignee_user["name"],
                                    wo_title=title,
                                    wo_display_id=display_id,
                                    wo_description=description,
                                    wo_priority=priority,
                                    wo_status="open",
                                    wo_deadline=None,
                                    wo_created_at=now,
                                    assigned_by_name=user.get("name", "Admin"),
                                    assigned_by_email=user.get("email", ""),
                                    employee_department=dept_name,
                                    dashboard_url=f"{settings.FRONTEND_URL}/work-orders"
                                )
                            except Exception as e:
                                print(f"[ListingHealthAssign] Failed to queue reassignment email background task: {e}")
                                
                cursor.execute(
                    """
                    INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp, note)
                    VALUES (?, ?, 'reassigned', ?, ?)
                    """,
                    (wo_id, user["id"], now, f"Reassigned by {user.get('name')}")
                )
            else:
                # Create new Work Order
                cursor.execute(
                    """
                    INSERT INTO work_orders 
                    (title, description, created_by, priority, status, deadline, created_at, updated_at, imported_from)
                    VALUES (?, ?, ?, ?, 'open', NULL, ?, ?, ?)
                    """,
                    (title, description, user["id"], priority, now, now, import_ref)
                )
                wo_id = cursor.lastrowid
                display_id = f"WO-{wo_id:03d}"
                cursor.execute("UPDATE work_orders SET display_id = ? WHERE sqlid = ?", (display_id, wo_id))
                
                if payload.userId is not None:
                    cursor.execute(
                        "INSERT INTO work_order_assignees (work_order_id, user_id) VALUES (?, ?)",
                        (wo_id, payload.userId)
                    )
                    cursor.execute(
                        "INSERT INTO notifications (user_id, work_order_id, type, message, created_at) VALUES (?,?,?,?,?)",
                        (payload.userId, wo_id, "assigned", f"You have been assigned to {display_id}: {title}", datetime.utcnow().isoformat())
                    )
                    
                    # Send email
                    assignee_user = resolve_user_identities([payload.userId]).get(payload.userId)
                    if assignee_user:
                        dept_name = None
                        if assignee_user["department_id"]:
                            dept_row = cursor.execute(
                                "SELECT name FROM departments WHERE id = ?",
                                (assignee_user["department_id"],)
                            ).fetchone()
                            if dept_row:
                                dept_name = dept_row["name"]
                        try:
                            background_tasks.add_task(
                                send_work_order_assignment_email,
                                to_email=assignee_user["email"],
                                to_name=assignee_user["name"],
                                wo_title=title,
                                wo_display_id=display_id,
                                wo_description=description,
                                wo_priority=priority,
                                wo_status="open",
                                wo_deadline=None,
                                wo_created_at=now,
                                assigned_by_name=user.get("name", "Admin"),
                                assigned_by_email=user.get("email", ""),
                                employee_department=dept_name,
                                dashboard_url=f"{settings.FRONTEND_URL}/work-orders"
                            )
                        except Exception as e:
                            print(f"[ListingHealthAssign] Failed to queue assignment email background task: {e}")
                            
                cursor.execute(
                    """
                    INSERT INTO work_order_activity (work_order_id, user_id, action, timestamp)
                    VALUES (?, ?, 'created', ?)
                    """,
                    (wo_id, user["id"], now)
                )
                
            conn.commit()
            
        if payload.userId is not None:
            u_row = resolve_user_identities([payload.userId]).get(payload.userId)
            if u_row:
                return {"id": u_row["id"], "name": u_row["name"]}
        return None
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database transaction failed: {e}")
