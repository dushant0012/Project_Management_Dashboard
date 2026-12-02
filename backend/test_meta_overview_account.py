import unittest
from unittest.mock import patch

from services.ads import meta_ads_service


class MetaOverviewAccountTests(unittest.TestCase):
    def test_account_info_maps_fields(self):
        graph = {
            "id": "act_123",
            "name": "The Dress Outlet",
            "currency": "USD",
            "timezone_name": "America/Los_Angeles",
        }
        with patch.object(meta_ads_service, "ACCOUNT_ID", "123"), \
                patch.object(meta_ads_service, "_cache_get", return_value=None), \
                patch.object(meta_ads_service, "_cache_set") as cache_set, \
                patch.object(meta_ads_service, "_call_graph", return_value=graph) as call:
            result = meta_ads_service._fetch_account_info()

        self.assertEqual(result, {
            "id": "123",
            "name": "The Dress Outlet",
            "currency": "USD",
            "timezone": "America/Los_Angeles",
            "api_version": meta_ads_service.API_VERSION,
        })
        call.assert_called_once_with("act_123", {"fields": "name,currency,timezone_name"})
        self.assertEqual(cache_set.call_args.args[1], result)
        self.assertEqual(cache_set.call_args.args[2], 3600)

    def test_account_info_reuses_account_scoped_cache(self):
        account = {"id": "123", "name": "Cached", "currency": "EUR", "timezone": "UTC"}
        with patch.object(meta_ads_service, "ACCOUNT_ID", "123"), \
                patch.object(meta_ads_service, "_cache_get", return_value=account) as cache_get, \
                patch.object(meta_ads_service, "_call_graph") as call:
            self.assertEqual(meta_ads_service._fetch_account_info(), account)
        self.assertIn("act_123", cache_get.call_args.args[0])
        self.assertIn(meta_ads_service.API_VERSION, cache_get.call_args.args[0])
        call.assert_not_called()

    def test_account_info_failure_is_soft(self):
        with patch.object(meta_ads_service, "ACCOUNT_ID", "123"), \
                patch.object(meta_ads_service, "_cache_get", return_value=None), \
                patch.object(meta_ads_service, "_cache_set") as cache_set, \
                patch.object(meta_ads_service, "_call_graph", side_effect=RuntimeError("Meta API: boom")):
            result = meta_ads_service._fetch_account_info()

        self.assertEqual(result, {
            "id": "123",
            "name": None,
            "currency": None,
            "timezone": None,
            "api_version": meta_ads_service.API_VERSION,
        })
        cache_set.assert_not_called()

    def test_overview_includes_account(self):
        account = {"id": "123", "name": "X", "currency": "USD", "timezone": "UTC", "api_version": "v22.0"}
        with patch.object(meta_ads_service, "_cache_get", return_value=None), \
                patch.object(meta_ads_service, "_cache_set"), \
                patch.object(meta_ads_service, "_call_meta", return_value=[]), \
                patch.object(meta_ads_service, "_fetch_campaign_statuses_and_budgets", return_value={}), \
                patch.object(meta_ads_service, "_fetch_account_info", return_value=account):
            result = meta_ads_service.get_overview("2026-11-01", "2026-11-02")

        self.assertEqual(result["account"]["name"], "X")


if __name__ == "__main__":
    unittest.main()
