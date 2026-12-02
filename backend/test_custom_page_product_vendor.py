"""Products vendor defaults must follow the source, across presentation templates."""
from contextlib import contextmanager
import json
import sqlite3
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from routes import custom_pages
from services import order_management_legacy_guard


class ProductVendorFilterTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE custom_pages (id TEXT, title TEXT, icon TEXT, template_type TEXT, data_source_id TEXT,
                source_type TEXT, sheet_url TEXT, tab_name TEXT, sources_json TEXT, filter_config TEXT,
                tools_config TEXT, workspace_config TEXT, updated_at TEXT);
            CREATE TABLE custom_page_datasets (id TEXT, page_id TEXT, name TEXT, columns_json TEXT, default_filters_json TEXT);
            CREATE TABLE custom_page_rows (id TEXT, dataset_id TEXT, data_json TEXT, created_at TEXT);
            CREATE TABLE custom_page_connections (page_id TEXT, enabled INTEGER, config_json TEXT);
            INSERT INTO custom_pages VALUES ('test', 'Products', '', 'custom', 'products',
                'database', '', '', '[]', '{}', '{}', '{}', '2026-11-04');
        """)
        columns = [{"name": name, "type": "text", "required": False, "filterable": False}
                   for name in ("Style Number", "Vendor")]
        self.conn.execute("INSERT INTO custom_page_datasets VALUES ('dataset','test','Products',?,'{}')", (json.dumps(columns),))
        for index, vendor in enumerate(("Other Vendor", "Master Products", "Master Products", "Third Vendor")):
            self.conn.execute("INSERT INTO custom_page_rows VALUES (?, 'dataset', ?, '2026-11-04')",
                              (str(index), json.dumps({"Style Number": str(index), "Vendor": vendor})))
        self.conn.commit()

        @contextmanager
        def connection(*args, **kwargs):
            yield self.conn

        patcher = patch.object(custom_pages, "get_db", connection)
        patcher.start()
        self.addCleanup(patcher.stop)
        guard_patcher = patch.object(order_management_legacy_guard, "get_db", connection)
        guard_patcher.start()
        self.addCleanup(guard_patcher.stop)
        app = FastAPI()
        app.include_router(custom_pages.router)
        app.dependency_overrides[custom_pages.get_current_user] = lambda: {"id": 1, "role": "admin"}
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def read(self, **params):
        response = self.client.get("/api/custom-pages/test/data", params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_default_vendor_applies_before_pagination_for_every_layout(self):
        for template in ("products", "custom", "collection", "inventory_update", "inventory", "oos", "shipping", "workfolio", "order"):
            with self.subTest(template=template):
                self.conn.execute("UPDATE custom_pages SET template_type=?", (template,))
                data = self.read(limit=1, page=2)
                self.assertEqual(data["total_rows"], 2)
                self.assertEqual(data["source_total_rows"], 4)
                self.assertEqual(data["rows"][0]["Style Number"], "2")
                self.assertEqual(data["rows"][0]["Vendor"], "Master Products")
                self.assertEqual(data["filter_config"]["default_filters"]["Vendor"], "Master Products")
                self.assertEqual(data["filter_config"]["columns"][0], "Vendor")
                self.assertIn("Other Vendor", data["filter_options"]["Vendor"])

    def test_other_vendor_and_all_vendors_can_be_selected(self):
        data = self.read(filters=json.dumps({"Vendor": "Other Vendor"}))
        self.assertEqual(data["total_rows"], 1)
        self.assertEqual(data["rows"][0]["Vendor"], "Other Vendor")
        for filters in ({}, {"Vendor": ""}):
            with self.subTest(filters=filters):
                data = self.read(filters=json.dumps(filters), limit=1)
                self.assertEqual(data["total_rows"], 4)
                self.assertEqual(set(data["filter_options"]["Vendor"]), {"Master Products", "Other Vendor", "Third Vendor"})

    def test_default_overrides_saved_vendor_but_preserves_other_defaults(self):
        self.conn.execute("UPDATE custom_page_datasets SET default_filters_json=?",
                          (json.dumps({"Vendor": "Other Vendor", "Style Number": "2"}),))
        data = self.read()
        self.assertEqual(data["total_rows"], 1)
        self.assertEqual(data["rows"][0]["Style Number"], "2")

    def test_products_layout_does_not_filter_another_source(self):
        self.conn.execute("UPDATE custom_pages SET template_type='products', data_source_id='manual'")
        data = self.read(limit=1)
        self.assertEqual(data["total_rows"], 4)
        self.assertNotIn("Vendor", data["filter_config"]["default_filters"])

    def test_empty_master_catalogue_keeps_vendor_selector_available(self):
        self.conn.execute("DELETE FROM custom_page_rows WHERE id IN ('1', '2')")
        data = self.read()
        self.assertEqual(data["total_rows"], 0)
        self.assertIn("Master Products", data["filter_options"]["Vendor"])
        self.assertIn("Other Vendor", data["filter_options"]["Vendor"])


if __name__ == "__main__":
    unittest.main()
