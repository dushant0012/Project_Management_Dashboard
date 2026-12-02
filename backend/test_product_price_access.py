import inspect
import sqlite3
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from dashboard_catalog import get_catalog, validate_dashboard_features
from routes import products
from services import dashboard_features


class ProductPriceAccessTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE visibility_rules (user_id INTEGER, section TEXT, can_view INTEGER, can_edit INTEGER);
            INSERT INTO visibility_rules VALUES (1, 'products', 1, 1);
            CREATE TABLE user_dashboard_feature_grants (user_id INTEGER, section TEXT, feature_key TEXT, allowed INTEGER);
            INSERT INTO user_dashboard_feature_grants VALUES (1, 'products', 'can_feature_products_price', 1);
            INSERT INTO user_dashboard_feature_grants VALUES (1, 'products', 'can_feature_products_edit_price', 0);
        """)
        dashboard = next(item for item in get_catalog()["dashboards"] if item["id"] == "products")
        self.snapshot = {"dashboards": [{**dashboard, "enabled": True, "admin_only": False}]}
        self.user = {"id": 1, "role": "user"}
        for target, kwargs in (
            ("services.dashboard_features.get_user_db", {"return_value": self.conn}),
            ("services.dashboard_features.menu_snapshot", {"return_value": self.snapshot}),
            ("services.dashboard_menu.menu_snapshot", {"return_value": self.snapshot}),
            ("routes.products._has_products_issues_access", {"return_value": False}),
            ("routes.products.check_section_access", {"return_value": True}),
        ):
            mock = patch(target, **kwargs)
            mock.start()
            self.addCleanup(mock.stop)

    def grant(self, key, enabled):
        self.conn.execute("UPDATE user_dashboard_feature_grants SET allowed=? WHERE feature_key=?", (int(enabled), key))
        self.conn.commit()

    def assert_forbidden(self, fn):
        with self.assertRaises(HTTPException) as error:
            fn()
        self.assertEqual(error.exception.status_code, 403)

    async def test_price_only_reader_loads_products_without_all_access(self):
        validate_dashboard_features(self.snapshot["dashboards"])
        self.assert_forbidden(lambda: dashboard_features.enforce_dashboard_feature(self.user, "products", "can_feature_products_all"))
        self.assertEqual(await products._require_product_table(self.user), self.user)
        self.assertEqual(await products._require_product_metadata()(self.user), self.user)

    async def test_readonly_and_revoked_price_access_cannot_push_on_any_channel(self):
        for endpoint in (products.push_price, products.push_faire_price, products.push_faire_im_price):
            checker = inspect.signature(endpoint).parameters["user"].default.dependency
            self.assert_forbidden(lambda: checker(self.user))
            self.grant("can_feature_products_edit_price", True)
            self.assertEqual(checker(self.user), self.user)
            self.grant("can_feature_products_price", False)
            self.assert_forbidden(lambda: checker(self.user))
            self.grant("can_feature_products_price", True)
            self.grant("can_feature_products_edit_price", False)

    async def test_queue_respects_price_edit_revocation_without_affecting_tags(self):
        self.assertNotIn("price_update", products._shopify_queue_actions(self.user, edit=True))
        self.assertIn("tag_add", products._shopify_queue_actions(self.user, edit=True))
        self.grant("can_feature_products_edit_price", True)
        self.assertIn("price_update", products._shopify_queue_actions(self.user, edit=True))
        self.grant("can_feature_products_price", False)
        self.assertNotIn("price_update", products._shopify_queue_actions(self.user, edit=True))

    async def test_connection_evidence_requires_its_own_feature(self):
        self.conn.execute("INSERT INTO user_dashboard_feature_grants VALUES (1, 'products', 'can_feature_products_connection', 0)")
        self.conn.commit()
        checker = inspect.signature(products.get_product_connection_diagnostics).parameters["user"].default.dependency
        self.assert_forbidden(lambda: checker(self.user))
        self.grant("can_feature_products_connection", True)
        self.assertEqual(checker(self.user), self.user)


if __name__ == "__main__":
    unittest.main()
