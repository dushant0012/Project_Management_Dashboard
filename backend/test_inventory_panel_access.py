import sqlite3
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from models import normalize_section_permissions
from dashboard_catalog import get_catalog, validate_dashboard_features
from routes import ops_health
from services import dashboard_features

CATALOG = {item["id"]: item for item in get_catalog()["dashboards"]}


class InventoryHealthAccessTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE visibility_rules (user_id INTEGER, section TEXT, can_view INTEGER, can_edit INTEGER);
            INSERT INTO visibility_rules VALUES (1, 'products', 1, 0);
            CREATE TABLE user_dashboard_feature_grants (user_id INTEGER, section TEXT, feature_key TEXT, allowed INTEGER);
            INSERT INTO user_dashboard_feature_grants VALUES (1, 'products', 'can_feature_inventory_health', 0);
        """)
        snapshot = {"dashboards": [{**CATALOG[key], "enabled": True, "admin_only": False} for key in ("products", "inventory_health")]}
        for target, value in (
            ("services.dashboard_features.get_user_db", self.conn),
            ("services.dashboard_features.menu_snapshot", snapshot),
            ("services.dashboard_menu.menu_snapshot", snapshot),
            ("routes.ops_health.health_page", {"ok": True}),
        ):
            mock = patch(target, return_value=value)
            mock.start()
            self.addCleanup(mock.stop)
        validate_dashboard_features(snapshot["dashboards"])
        self.user = {"id": 1, "role": "user"}

    def grant(self, enabled):
        self.conn.execute("UPDATE user_dashboard_feature_grants SET allowed=?", (int(enabled),))
        self.conn.commit()

    def test_panel_follows_its_own_switch(self):
        with self.assertRaises(HTTPException) as error:
            ops_health.inventory_health(user=self.user)
        self.assertEqual(error.exception.status_code, 403)
        self.grant(True)
        self.assertEqual(ops_health.inventory_health(user=self.user), {"ok": True})
        self.assertEqual(ops_health.inventory_health(refresh=True, user=self.user), {"ok": True})

    def test_admin_always_passes(self):
        self.assertEqual(ops_health.inventory_health(user={"id": 2, "role": "admin"}), {"ok": True})


class DialogPayloadTests(unittest.TestCase):
    """What the Access control dialog sends survives the server's normalisation unchanged."""

    def features(self, dashboard_id):
        return CATALOG[dashboard_id]["features"]

    def test_dropship_view_and_edit(self):
        view_only = {"can_view": True, "can_edit": False, "can_feature_dropship_connection": True,
                     "can_feature_dropship_connections": True, "can_feature_dropship_row_details": True, "can_feature_dropship_edit_sheet": False}
        saved = normalize_section_permissions("dropship_checker", view_only, self.features("dropship_checker"), feature_view_allowed=True)
        self.assertTrue(saved["can_view"]); self.assertFalse(saved["can_edit"]); self.assertTrue(saved["can_feature_dropship_row_details"])
        edit = {**view_only, "can_edit": True, "can_feature_dropship_edit_sheet": True}
        saved = normalize_section_permissions("dropship_checker", edit, self.features("dropship_checker"), feature_view_allowed=True)
        self.assertTrue(saved["can_edit"]); self.assertTrue(saved["can_feature_dropship_edit_sheet"])
        off = {**edit, "can_view": False, "can_edit": False, "can_feature_dropship_edit_sheet": False}
        saved = normalize_section_permissions("dropship_checker", off, self.features("dropship_checker"), feature_view_allowed=False)
        self.assertFalse(saved["can_view"]); self.assertFalse(saved["can_feature_dropship_edit_sheet"])

    def test_oos_view_switch(self):
        on = {"can_view": True, "can_edit": False, "can_sub_view_product_errors_oos": True,
              **{key: True for key in ("can_feature_pe_oos_overview", "can_feature_pe_oos_details", "can_feature_pe_oos_connections", "can_feature_pe_oos_image", "can_feature_pe_oos_refresh")}}
        saved = normalize_section_permissions("product_errors", on, self.features("product_errors"), feature_view_allowed=True)
        self.assertTrue(saved["can_sub_view_product_errors_oos"]); self.assertTrue(saved["can_feature_pe_oos_details"])
        saved = normalize_section_permissions("product_errors", {**on, "can_sub_view_product_errors_oos": False}, self.features("product_errors"), feature_view_allowed=True)
        self.assertFalse(saved["can_sub_view_product_errors_oos"]); self.assertTrue(saved["can_view"])

    def test_inventory_health_view_switch(self):
        for enabled in (True, False):
            saved = normalize_section_permissions("products", {"can_view": True, "can_edit": False, "can_feature_inventory_health": enabled},
                                                  dashboard_features.features_by_section(list(CATALOG.values()))["products"], feature_view_allowed=True)
            self.assertIs(saved["can_feature_inventory_health"], enabled)


if __name__ == "__main__":
    unittest.main()
