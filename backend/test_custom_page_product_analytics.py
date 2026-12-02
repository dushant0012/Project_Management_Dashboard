import json
import unittest
from unittest.mock import patch

from routes import custom_pages
from services import custom_page_connections, custom_page_providers
import test_custom_page_product_vendor as vendor_tests


class ProductAnalyticsTests(unittest.TestCase):
    def setUp(self):
        vendor_tests.ProductVendorFilterTests.setUp(self)
        self.conn.execute("ALTER TABLE custom_page_rows ADD COLUMN updated_at TEXT")
        self.conn.execute("UPDATE custom_page_datasets SET columns_json=?",
                          (json.dumps(custom_page_providers.PRODUCT_COLUMNS),))
        for provider in ("shopify.products", "ga4.products", "database.products"):
            self.conn.execute("INSERT INTO custom_page_connections VALUES ('test',1,?)",
                              (json.dumps({"provider_id": provider}),))
        self.conn.execute("DELETE FROM custom_page_rows")
        self.connection_patch = patch.object(custom_page_connections, "get_db", custom_pages.get_db)
        self.connection_patch.start()
        self.addCleanup(self.connection_patch.stop)

    read = vendor_tests.ProductVendorFilterTests.read

    def sync(self, row):
        return custom_page_connections._apply_database_rows("test", [row], "upsert", "Style Number", sparse=True)

    def test_sync_keeps_windows_across_provider_merges_and_row_edits(self):
        self.sync({"Style Number": "1249", "Vendor": "Master Products", "Stock": 219,
                   "Sold": 55, "Retail Sold": 25,
                   "_Product Sales Windows": json.dumps({"30d": {"sold": 55, "retail_sold": 25}, "60d": {"sold": 80, "retail_sold": 40}})})
        self.sync({"Style Number": "1249", "Views": 5016,
                   "_Product GA4 Windows": json.dumps({"30d": {"views": 5016}, "60d": {"views": 9000}})})
        self.sync({"Style Number": "1249", "Cost": 10,
                   "_Product Return Windows": json.dumps({"30d": {"returned": 5}, "60d": {"returned": 8}})})
        for template in ("products", "custom", "collection", "inventory_update", "workfolio", "oos"):
            with self.subTest(template=template):
                self.conn.execute("UPDATE custom_pages SET template_type=?", (template,))
                row = self.read()["rows"][0]
                self.assertEqual((row["Views"], row["Sold"], row["Retail Sold"], row["Return No"]), ("5016", "55", "25", "5"))
                self.assertEqual(row["Days of Inventory"], "262.8")
                self.assertAlmostEqual(float(row["Conversion Rate"]), 55 / 5016 * 100)
                self.assertNotIn("_Product Sales Windows", row)
                row = self.read(analytics_window=60)["rows"][0]
                self.assertEqual((row["Views"], row["Sold"], row["Days of Inventory"]), ("9000", "80", "328.5"))
        saved = json.loads(self.conn.execute("SELECT data_json FROM custom_page_rows").fetchone()[0])
        edited = custom_pages._validate_row_values(custom_page_providers.PRODUCT_COLUMNS,
                                                   {**saved, "Notes": "Keep analytics", "_row_id": "transport-only"})
        self.assertEqual(edited["_Product Sales Windows"], saved["_Product Sales Windows"])
        self.assertNotIn("_row_id", edited)

    def test_legacy_generic_values_are_only_a_30_day_fallback(self):
        self.sync({"Style Number": "1249", "Vendor": "Master Products", "Stock": 219,
                   "Views": 5016, "Sold": 55, "Retail Sold": 25})
        row = self.read()["rows"][0]
        self.assertEqual((row["Views"], row["Sold"], row["Days of Inventory"]), ("5016", "55", "262.8"))
        self.assertEqual(row["Return No"], "")
        row = self.read(analytics_window=60)["rows"][0]
        self.assertEqual((row["Views"], row["Sold"], row["Conversion Rate"], row["Days of Inventory"]), ("", "", "", ""))

    def test_real_zero_is_kept_and_missing_window_is_blank(self):
        item = {"Views": "5016", "Sold": "55", "_Product GA4 Windows": '{"30d":{"views":0}}',
                "_Product Sales Windows": '{"30d":{"sold":0,"retail_sold":0}}'}
        custom_page_providers.project_product_analytics_row(item, "30d", {"shopify.products", "ga4.products"}, {"Views", "Sold"})
        self.assertEqual((item["Views"], item["Sold"]), ("0", "0"))
        custom_page_providers.project_product_analytics_row(item, "14d", {"shopify.products", "ga4.products"}, {"Views", "Sold"})
        self.assertEqual((item["Views"], item["Sold"]), ("", ""))

    def test_enrichment_preserves_missing_cost_and_annual_returns(self):
        self.conn.executescript("CREATE TABLE product_costs (style_number TEXT, cost REAL); CREATE TABLE internal_product_tags (style_number TEXT, tag TEXT);")
        source = {"style": "1249", "tdo_price": 50, "wdo_price": 20, "units_returned_30d": 5, "units_returned_12m": 11}
        with patch.object(custom_page_providers, "_product_dashboard_rows", return_value=[source]), \
             patch.object(custom_page_providers, "get_db", custom_pages.get_db), \
             patch("routes.products._load_product_semrush_metrics", return_value={}), \
             patch("services.reviews_service.get_product_review_summary_map", return_value={}):
            row = custom_page_providers._database_products({})[0]
            self.assertEqual((row["Cost"], row["Wholesale X"], row["Volume"]), ("", "", ""))
            self.assertEqual(json.loads(row["_Product Return Windows"])["12m"]["returned"], 11)
            self.conn.execute("INSERT INTO product_costs VALUES ('1249',10)")
            row = custom_page_providers._database_products({})[0]
            self.assertEqual((row["Cost"], row["Retail X"], row["Wholesale X"]), (10, "5.0 x", "2.0 x"))

    def test_product_providers_declare_internal_columns_for_old_pages(self):
        for provider in ("shopify.products", "ga4.products", "database.products", "gmc.products"):
            names = {column["name"] for column in custom_page_providers.provider_definition(provider)["columns"]}
            self.assertTrue(custom_page_providers.PRODUCT_INTERNAL_COLUMNS.issubset(names))

    def test_entire_pipeline_is_queued_before_response_and_runs_in_order(self):
        self.conn.executescript("""
            ALTER TABLE custom_page_connections ADD COLUMN id TEXT;
            ALTER TABLE custom_page_connections ADD COLUMN kind TEXT DEFAULT 'api';
            UPDATE custom_page_connections SET id = json_extract(config_json, '$.provider_id');
            CREATE TABLE custom_page_sync_runs (connection_id TEXT, status TEXT);
        """)
        self.conn.execute("INSERT INTO custom_page_connections VALUES ('test',1,?, 'gmc.products','api')",
                          (json.dumps({"provider_id": "gmc.products"}),))
        from fastapi import BackgroundTasks
        import asyncio
        tasks = BackgroundTasks()
        with patch.object(custom_pages, "_enforce_provider_access"), \
             patch.object(custom_page_connections, "start_connection_run", side_effect=lambda cid, trigger: ("run-" + cid, True)), \
             patch.object(custom_pages, "_run_custom_page_connection_background") as execute:
            result = custom_pages.start_custom_page_product_sync("test", tasks, {"id": 1, "role": "admin"})
            expected = ["shopify.products", "ga4.products", "database.products", "gmc.products"]
            self.assertEqual([run["connection_id"] for run in result["runs"]], expected)
            execute.assert_not_called()
            asyncio.run(tasks())
            self.assertEqual([call.args[0] for call in execute.call_args_list], expected)
            self.conn.execute("INSERT INTO custom_page_sync_runs VALUES ('shopify.products','running')")
            with self.assertRaises(custom_pages.HTTPException) as error:
                custom_pages.start_custom_page_product_sync("test", BackgroundTasks(), {"id": 1, "role": "admin"})
            self.assertEqual(error.exception.status_code, 409)


if __name__ == "__main__":
    unittest.main()
