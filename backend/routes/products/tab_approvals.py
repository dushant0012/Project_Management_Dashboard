"""Shared manager sign-off for Products tabs, independent of per-user preferences."""
if __name__ != "routes.products":
    raise RuntimeError("Import routes.products. This file is not a standalone module.")

from typing import Literal, Optional
from pydantic import StrictBool, model_validator

ProductApprovalTab = Literal["all", "price", "issues", "productSync", "imageHealth", "customLabel", "productFeedAudit", "connectionSheet", "connection"]
ApprovalStatus = Literal["none", "not_approved", "working", "approved"]


class ProductTabApprovalUpdate(BaseModel):
    approved: Optional[StrictBool] = None
    status: Optional[ApprovalStatus] = None

    @model_validator(mode="after")
    def _one_of(self):
        if (self.approved is None) == (self.status is None):
            raise ValueError("Send either status or approved")
        if self.status is None:
            self.status = "approved" if self.approved else "not_approved"
        return self


def _check_product_approval_access(user, tab):
    from services.dashboard_features import enforce_dashboard_feature
    if not check_section_access(user, "products"):
        raise HTTPException(403, "Products access required")
    if tab == "imageHealth":
        from services.dashboard_menu import menu_snapshot
        dashboard = next((item for item in menu_snapshot()["dashboards"] if item["id"] == "products"), None)
        if not dashboard or not dashboard["enabled"] or not any(item["key"] == "image_health" and item["enabled"] for item in dashboard.get("tabs", [])):
            raise HTTPException(403, "Image Health panel is disabled")
        return
    if tab in ("issues", "productSync"):
        if not _has_products_issues_access(user):
            raise HTTPException(403, "Products Sync access required")
        return
    feature = {"customLabel": "all", "connectionSheet": "connection_sheet", "productFeedAudit": "product_feed_audit"}.get(tab, tab)
    enforce_dashboard_feature(user, "products", f"can_feature_products_{feature}")
    flag = {"price": "need_sub_edit_push_view_price", "customLabel": "need_sub_edit_push_view_google_label"}.get(tab)
    if flag and not check_section_access(user, "products", **{flag: True}):
        raise HTTPException(403, "Product tab access required")


def _can_approve_product_tab(user):
    return user.get("role") in ("admin", "manager") and check_section_access(user, "products", need_edit=True)


def _can_mark_working(user):
    return check_section_access(user, "products", need_edit=True)


def _ensure_product_approvals(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS product_tab_approvals (
        tab TEXT PRIMARY KEY, approved INTEGER NOT NULL,
        actor_id INTEGER NOT NULL, actor_name TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS product_tab_approval_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, tab TEXT NOT NULL, approved INTEGER NOT NULL,
        actor_id INTEGER NOT NULL, actor_name TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    for table in ("product_tab_approvals", "product_tab_approval_history"):
        if "status" not in {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN status TEXT")


def _status_of(row):
    if not row:
        return "none"
    return row["status"] or ("approved" if row["approved"] else "not_approved")


def _product_approval_payload(conn, tab, user):
    row = conn.execute("SELECT * FROM product_tab_approvals WHERE tab = ?", (tab,)).fetchone()
    status = _status_of(row)
    return {"tab": tab, "status": status, "approved": status == "approved",
            "actor_name": row["actor_name"] if row else None,
            "updated_at": row["updated_at"] if row else None,
            "can_approve": _can_approve_product_tab(user),
            "can_mark_working": _can_mark_working(user)}


@router.get("/tab-approvals/{tab}")
def get_product_tab_approval(tab: ProductApprovalTab, user: dict = Depends(get_current_user)):
    _check_product_approval_access(user, tab)
    with get_db(write=True) as conn:
        _ensure_product_approvals(conn)
        return _product_approval_payload(conn, tab, user)


@router.put("/tab-approvals/{tab}")
def set_product_tab_approval(tab: ProductApprovalTab, data: ProductTabApprovalUpdate, user: dict = Depends(get_current_user)):
    _check_product_approval_access(user, tab)
    with get_db(write=True) as conn:
        _ensure_product_approvals(conn)
        current = _status_of(conn.execute("SELECT * FROM product_tab_approvals WHERE tab = ?", (tab,)).fetchone())
        # Approving, or undoing an approval, is a manager's call; anyone who edits Products can flag work in progress.
        if "approved" in (data.status, current):
            if not _can_approve_product_tab(user):
                raise HTTPException(403, "A manager with Products edit access must approve this tab")
        elif not _can_mark_working(user):
            raise HTTPException(403, "Products edit access is required to change this tab's status")
        values = (tab, int(data.status == "approved"), user["id"], user.get("name") or "Manager", datetime.now(timezone.utc).isoformat(), data.status)
        conn.execute("""INSERT INTO product_tab_approvals (tab, approved, actor_id, actor_name, updated_at, status) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(tab) DO UPDATE SET approved=excluded.approved, status=excluded.status,
            actor_id=excluded.actor_id, actor_name=excluded.actor_name, updated_at=excluded.updated_at""", values)
        conn.execute("""INSERT INTO product_tab_approval_history
            (tab, approved, actor_id, actor_name, updated_at, status) VALUES (?, ?, ?, ?, ?, ?)""", values)
        return _product_approval_payload(conn, tab, user)


# Dashboard-wide reviews reuse the existing durable store and audit history.
# Namespaced keys keep every dashboard/panel independent of legacy Products tabs.
def _panel_approval_access(user, dashboard_id, tab):
    import re
    from services.dashboard_menu import menu_snapshot
    from services.dashboard_features import enforce_dashboard_feature
    if not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,160}", tab):
        raise HTTPException(422, "Invalid panel key")
    # App registers these admin-only pages outside the dashboard menu.
    if dashboard_id in ("ai_usages", "bot_management"):
        if user.get("role") != "admin":
            raise HTTPException(403, "Admin access required")
        return {"can_mark_working": True, "can_approve": True}
    if dashboard_id.startswith("sheet:"):
        from routes.merchandising.template_sheet import get_custom_sheet_metadata, SheetConfig, _check_named_access
        row = get_custom_sheet_metadata(dashboard_id[6:], user)
        config = SheetConfig(key=row["sheet_key"], section=row["section_group"].lower(),
                             viewer_emails=row["viewer_emails"], editor_emails=row["editor_emails"])
        editable = True
        try:
            _check_named_access(config, user, need_edit=True)
        except HTTPException as exc:
            if exc.status_code != 403:
                raise
            editable = False
        return {"can_mark_working": editable, "can_approve": editable and user.get("role") in ("admin", "manager")}
    if dashboard_id.startswith("custom:"):
        with get_db() as conn:
            page = conn.execute("SELECT template_type, data_source_id FROM custom_pages WHERE id = ?", (dashboard_id[7:],)).fetchone()
        if not page:
            raise HTTPException(404, "Panel not found")
        from routes.custom_pages import _enforce_workfolio_custom_page_access
        _enforce_workfolio_custom_page_access(user, page["template_type"], page["data_source_id"])
        sections = ["custom_pages"]
    else:
        ecommerce_key = dashboard_id[10:] if dashboard_id.startswith("ecommerce:") else None
        lookup_id = "ecommerce_dashboard" if ecommerce_key else dashboard_id
        dashboard = next((item for item in menu_snapshot()["dashboards"] if item["id"] == lookup_id), None)
        if not dashboard or not dashboard["enabled"] or dashboard.get("redirect"):
            raise HTTPException(404, "Dashboard not available")
        if dashboard.get("admin_only") and user.get("role") != "admin":
            raise HTTPException(403, "Admin access required")
        if ecommerce_key:
            from routes.ecommerce_dashboards import get_dashboard
            get_dashboard(ecommerce_key, user)
        if dashboard_id == "products":
            # A pop-up's review ("popup.<kind>") follows the dashboard's Overview access.
            _check_product_approval_access(user, "all" if tab == "overview" or tab.startswith("popup.") else tab)
        sections = dashboard.get("access_sections") or ([dashboard["section"]] if dashboard.get("section") else [])
        registered_tab = next((item for item in dashboard.get("tabs", []) if item["key"] == tab), None)
        if registered_tab and not registered_tab["enabled"]:
            raise HTTPException(403, "Panel is disabled")
        # A feature that belongs to another registered tab (e.g. "cs_klaviyo", which shares
        # the "Klaviyo" label and the "_klaviyo" suffix) must not gate this tab.
        other_tabs = [item["key"] for item in dashboard.get("tabs", []) if item["key"] != tab]
        for feature in dashboard.get("features", []):
            if feature.get("kind") != "tab" or any(feature["key"].endswith("_" + key) for key in other_tabs):
                continue
            if feature["key"].endswith("_" + tab) or (registered_tab and feature["label"] == registered_tab["label"]):
                enforce_dashboard_feature(user, dashboard["section"], feature["key"])
    if sections and not any(check_section_access(user, section) for section in sections):
        raise HTTPException(403, "Dashboard access required")
    editable = user.get("role") == "admin" or any(check_section_access(user, section, need_edit=True) for section in sections)
    return {"can_mark_working": editable, "can_approve": editable and user.get("role") in ("admin", "manager")}


def _panel_approval_payload(conn, key, permissions):
    row = conn.execute("SELECT * FROM product_tab_approvals WHERE tab = ?", (key,)).fetchone()
    status = _status_of(row)
    return {"tab": key, "status": status, "approved": status == "approved",
            "actor_name": row["actor_name"] if row else None,
            "updated_at": row["updated_at"] if row else None, **permissions}


@router.get("/panel-approvals/{dashboard_id}/{tab}")
def get_panel_approval(dashboard_id: str, tab: str, user: dict = Depends(get_current_user)):
    permissions = _panel_approval_access(user, dashboard_id, tab)
    with get_db(write=True) as conn:
        _ensure_product_approvals(conn)
        return _panel_approval_payload(conn, f"panel:{dashboard_id}:{tab}", permissions)


@router.put("/panel-approvals/{dashboard_id}/{tab}")
def set_panel_approval(dashboard_id: str, tab: str, data: ProductTabApprovalUpdate, user: dict = Depends(get_current_user)):
    permissions = _panel_approval_access(user, dashboard_id, tab)
    key = f"panel:{dashboard_id}:{tab}"
    with get_db(write=True) as conn:
        _ensure_product_approvals(conn)
        current = _status_of(conn.execute("SELECT * FROM product_tab_approvals WHERE tab = ?", (key,)).fetchone())
        required = "can_approve" if "approved" in (data.status, current) else "can_mark_working"
        if not permissions[required]:
            raise HTTPException(403, "Manager approval required" if required == "can_approve" else "Dashboard edit access required")
        values = (key, int(data.status == "approved"), user["id"], user.get("name") or "Manager", datetime.now(timezone.utc).isoformat(), data.status)
        conn.execute("""INSERT INTO product_tab_approvals (tab, approved, actor_id, actor_name, updated_at, status) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(tab) DO UPDATE SET approved=excluded.approved, status=excluded.status,
            actor_id=excluded.actor_id, actor_name=excluded.actor_name, updated_at=excluded.updated_at""", values)
        conn.execute("""INSERT INTO product_tab_approval_history
            (tab, approved, actor_id, actor_name, updated_at, status) VALUES (?, ?, ?, ?, ?, ?)""", values)
        return _panel_approval_payload(conn, key, permissions)
