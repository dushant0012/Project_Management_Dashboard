"""Shared department reviews: isolation, persistence and permission boundaries."""
from types import ModuleType
from unittest.mock import patch

from test_product_tab_approvals import ProductTabApprovalTests


class PanelApprovalTests(ProductTabApprovalTests):
    def test_admin_page_reviews_are_admin_only_and_persist(self):
        for dashboard in ("ai_usages", "bot_management"):
            url = f"/products/panel-approvals/{dashboard}/popup.detail"
            for role in ("employee", "manager"):
                self.user.update(role=role)
                self.assertEqual(self.client.get(url).status_code, 403)
                self.assertEqual(self.client.put(url, json={"status": "working"}).status_code, 403)
            self.user.update(role="admin")
            self.assertEqual(self.client.put(url, json={"status": "approved"}).status_code, 200)
            self.assertEqual(self.client.get(url).json()["status"], "approved")

    def setUp(self):
        super().setUp()
        self.dashboards = [dict(id=name, enabled=True, section=name, access_sections=[name],
                                tabs=[dict(key="overview", label="Overview", enabled=True)],
                                features=[]) for name in ("inventory", "marketing")]
        menu = ModuleType("services.dashboard_menu")
        menu.menu_snapshot = lambda: {"dashboards": self.dashboards}
        self.menu_patch = patch.dict("sys.modules", {"services.dashboard_menu": menu})
        self.menu_patch.start()
        self.addCleanup(self.menu_patch.stop)

    def test_panel_isolation_and_history(self):
        url = "/products/panel-approvals/inventory/overview"
        result = self.client.put(url, json={"status": "approved"})
        self.assertEqual(result.status_code, 200)
        self.assertTrue(self.client.get(url).json()["approved"])
        self.assertEqual(self.client.get("/products/panel-approvals/marketing/overview").json()["status"], "none")
        self.assertEqual(self.client.get("/products/panel-approvals/inventory/connections").json()["status"], "none")
        self.assertEqual(self.client.get("/products/tab-approvals/all").json()["status"], "none")
        self.assertEqual(self.db.execute("SELECT count(*) FROM product_tab_approval_history").fetchone()[0], 1)

    def test_panel_roles_and_disabled_dashboard(self):
        url = "/products/panel-approvals/inventory/overview"
        self.user.update(role="employee")
        self.assertEqual(self.client.put(url, json={"status": "working"}).status_code, 200)
        self.assertEqual(self.client.put(url, json={"status": "approved"}).status_code, 403)
        self.user.update(role="manager")
        self.assertEqual(self.client.put(url, json={"status": "approved"}).status_code, 200)
        self.user.update(role="employee")
        self.assertEqual(self.client.put(url, json={"status": "none"}).status_code, 403)
        self.user.update(edit=False)
        self.assertFalse(self.client.get(url).json()["can_mark_working"])
        self.assertEqual(self.client.put("/products/panel-approvals/marketing/overview", json={"status": "working"}).status_code, 403)
        self.user.update(view=False)
        self.assertEqual(self.client.get(url).status_code, 403)
        self.user.update(view=True)
        self.dashboards[0]["tabs"][0]["enabled"] = False
        self.assertEqual(self.client.get(url).status_code, 403)
        self.dashboards[0]["enabled"] = False
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.get("/products/panel-approvals/unknown/overview").status_code, 404)

    def test_feature_grants_and_invalid_status(self):
        url = "/products/panel-approvals/inventory/overview"
        self.dashboards[0]["features"] = [dict(key="can_feature_inventory_overview", label="Overview", kind="tab")]
        self.user.update(deny_feature=True)
        self.assertEqual(self.client.get(url).status_code, 403)
        self.user.update(deny_feature=False)
        self.assertEqual(self.client.put(url, json={"status": "invalid"}).status_code, 422)

    def test_edit_access_is_department_specific(self):
        def access(user, section, **kwargs):
            return not kwargs.get("need_edit") or section == "inventory"
        with patch.dict(self.approval_namespace, {"check_section_access": access}):
            self.assertEqual(self.client.put("/products/panel-approvals/inventory/overview", json={"status": "approved"}).status_code, 200)
            self.assertEqual(self.client.put("/products/panel-approvals/marketing/overview", json={"status": "approved"}).status_code, 403)
