import json
import sqlite3
import unittest
from contextlib import contextmanager
from unittest.mock import patch

from fastapi import HTTPException
from routes import custom_pages
from routes.custom_pages import _validate_row_values
from services import custom_page_providers
from services.ads import meta_ads_service


class AdsTemplateMetricsTests(unittest.TestCase):
    account = {"id": "123", "name": "European Store", "currency": "EUR", "timezone": "Europe/Paris"}

    def test_campaign_metrics_preserve_currency_and_missing_cpa_through_validation(self):
        campaigns = [
            {"id": "no-sales", "name": "No sales", "spend": 20, "purchases": 0, "daily_budget": 5},
            {"id": "sales", "name": "Sales", "spend": 30, "purchases": 2},
        ]
        with patch.object(meta_ads_service, "get_overview", return_value={"account": self.account, "campaigns": campaigns}), \
                patch.object(meta_ads_service, "_fetch_account_info") as fetch_account:
            records = custom_page_providers._meta_ads_campaigns({})
        fetch_account.assert_not_called()
        rows = [_validate_row_values(custom_page_providers.ADS_COLUMNS, row) for row in records]
        self.assertEqual(rows[0]["CPA"], "")
        self.assertEqual(rows[1]["CPA"], "15.0")
        self.assertEqual(rows[0]["_Ads Currency"], "EUR")
        self.assertEqual(rows[0]["_Ads Timezone"], "Europe/Paris")
        self.assertEqual(rows[0]["_Ads Account Name"], "European Store")
        self.assertEqual(rows[0]["Budget"], "5 EUR daily")

    def test_creative_payload_keeps_missing_cpa_and_account_context(self):
        ad = {"id": "ad-1", "campaign_id": "campaign-1", "campaign_name": "No sales", "spend": 20, "purchases": 0}
        with patch.object(meta_ads_service, "get_meta_gallery", return_value={"ads": [ad]}), \
                patch.object(meta_ads_service, "_fetch_account_info", return_value=self.account) as fetch_account:
            record = custom_page_providers._meta_ads_creatives({})[0]
        fetch_account.assert_called_once_with()
        self.assertIsNone(json.loads(record["_Ads Children"])[0]["cpa"])
        self.assertEqual(record["_Ads Currency"], "EUR")

    def test_missing_metadata_does_not_erase_a_previous_successful_sync(self):
        with patch.object(meta_ads_service, "get_overview", return_value={"campaigns": [{"id": "1", "name": "Campaign"}]}), \
                patch.object(meta_ads_service, "_fetch_account_info", return_value={"id": "123", "currency": None, "timezone": None, "name": None}):
            record = custom_page_providers._meta_ads_campaigns({})[0]
        self.assertNotIn("_Ads Currency", record)
        self.assertNotIn("_Ads Timezone", record)

    def test_creatives_with_duplicate_campaign_names_are_not_merged(self):
        ads = [{"id": f"a{index}", "campaign_id": f"c{index}", "campaign_name": "Duplicate", "adset_id": f"s{index}"} for index in (1, 2)]
        with patch.object(meta_ads_service, "get_meta_gallery", return_value={"ads": ads}), \
                patch.object(meta_ads_service, "_fetch_account_info", return_value=self.account):
            records = custom_page_providers._meta_ads_creatives({})
        self.assertEqual([row["Campaign ID"] for row in records], ["c1", "c2"])
        self.assertEqual(json.loads(records[0]["_Ads Children"])[0]["adset_id"], "s1")
        self.assertEqual(json.loads(records[1]["_Ads Children"])[0]["id"], "a2")


class AdsHierarchyTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE custom_pages (id TEXT, template_type TEXT, data_source_id TEXT, source_type TEXT);
            INSERT INTO custom_pages VALUES ('page', 'ads', 'ads', 'database');
            CREATE TABLE custom_page_datasets (id TEXT, page_id TEXT, columns_json TEXT, default_filters_json TEXT);
            INSERT INTO custom_page_datasets VALUES ('dataset', 'page', '[]', '{}');
            CREATE TABLE custom_page_rows (id TEXT, dataset_id TEXT, data_json TEXT);
            INSERT INTO custom_page_rows VALUES ('campaign-row', 'dataset', '{"Campaign ID":"c1","Synced At":"2026-11-17"}');
            CREATE TABLE custom_page_connections (page_id TEXT, enabled INTEGER, config_json TEXT);
            INSERT INTO custom_page_connections VALUES ('page',1,'{"provider_id":"meta_ads.creatives","days":7}');
        """)
        @contextmanager
        def database(*args, **kwargs):
            yield self.conn
        patched = patch.object(custom_pages, "get_db", database)
        patched.start()
        self.addCleanup(patched.stop)

    def test_scopes_gallery_by_campaign_id_and_uses_the_synced_report_window(self):
        with patch.object(meta_ads_service, "get_meta_gallery", return_value={"ads": [
            {"id": "a1", "campaign_id": "c1", "campaign_name": "Duplicate", "post_engagement": {"likes": 3, "comments": ["private comment"]}},
            {"id": "a2", "campaign_id": "c2", "campaign_name": "Duplicate"},
        ]}) as gallery:
            result = custom_pages.get_custom_page_ads_hierarchy("page", "campaign-row", {"role": "admin"})
        gallery.assert_called_once_with("2026-11-11", "2026-11-17")
        self.assertEqual([ad["id"] for ad in result["ads"]], ["a1"])
        self.assertEqual(result["ads"][0]["post_engagement"], {"likes": 3})

    def test_rejects_foreign_rows_and_non_ads_sources_before_fetching_meta(self):
        with patch.object(meta_ads_service, "get_meta_gallery") as gallery:
            with self.assertRaises(HTTPException) as missing:
                custom_pages.get_custom_page_ads_hierarchy("page", "another-pages-row", {"role": "admin"})
            self.assertEqual(missing.exception.status_code, 404)
            self.conn.execute("UPDATE custom_pages SET data_source_id='products'")
            with self.assertRaises(HTTPException) as wrong_source:
                custom_pages.get_custom_page_ads_hierarchy("page", "campaign-row", {"role": "admin"})
            self.assertEqual(wrong_source.exception.status_code, 400)
        gallery.assert_not_called()

    def test_upstream_failure_is_retryable_and_does_not_return_empty_success(self):
        with patch.object(meta_ads_service, "get_meta_gallery", side_effect=RuntimeError("private upstream detail")):
            with self.assertRaises(HTTPException) as failure:
                custom_pages.get_custom_page_ads_hierarchy("page", "campaign-row", {"role": "admin"})
        self.assertEqual(failure.exception.status_code, 502)
        self.assertNotIn("private", failure.exception.detail)

    def test_disconnected_page_does_not_fetch_live_ads(self):
        self.conn.execute("UPDATE custom_page_connections SET enabled=0")
        with patch.object(meta_ads_service, "get_meta_gallery") as gallery:
            with self.assertRaises(HTTPException) as disabled:
                custom_pages.get_custom_page_ads_hierarchy("page", "campaign-row", {"role": "admin"})
        self.assertEqual(disabled.exception.status_code, 409)
        gallery.assert_not_called()


if __name__ == "__main__":
    unittest.main()
