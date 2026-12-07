"""Ads must never substitute figures from a different date range."""
import unittest
from unittest.mock import patch

import requests
from v2.sources import ads

START, END = "2026-12-01", "2026-12-07"
DATA = {"campaigns": [{"id": "1", "name": "Saved campaign", "spend": 12, "ads": []}]}


class AdsFallbackTest(unittest.TestCase):
    def test_success_saves_under_requested_dates(self):
        with patch.object(ads, "_read", return_value=(DATA, "")), patch.object(ads.store, "save_workspace") as save:
            out = ads.load(START, END)
        self.assertEqual(save.call_args.args[0], f"{ads.KEEP}:{START}:{END}")
        self.assertFalse(out["meta"]["data_error"])
        self.assertTrue(out["meta"]["last_synced_at"])

    def test_wrong_range_is_not_shown(self):
        cached = {"data": DATA, "start": "2026-11-08", "end": END, "read_at": "2026-12-07T05:12:00Z"}
        with patch.object(ads, "_read", return_value=(None, "Request timed out.")), patch.object(ads.store, "get_workspace", return_value=cached):
            out = ads.load(START, END)
        self.assertEqual(out["rows"], [])
        self.assertIsNone(out["meta"]["last_synced_at"])
        self.assertTrue(out["meta"]["data_error"])
        self.assertIn("No saved data", out["meta"]["notice"])

    def test_legacy_matching_snapshot_is_preserved(self):
        cached = {"data": DATA, "start": START, "end": END, "read_at": "2026-12-07T05:12:00Z"}
        with patch.object(ads, "_read", return_value=(None, "Request timed out.")), patch.object(ads.store, "get_workspace", side_effect=[{}, cached]):
            out = ads.load(START, END)
        self.assertEqual(len(out["rows"]), 1)
        self.assertEqual(out["meta"]["last_synced_at"], cached["read_at"])
        self.assertIn("Showing saved data", out["meta"]["notice"])

    def test_empty_success_does_not_resurrect_old_records(self):
        with patch.object(ads, "_read", return_value=({"campaigns": []}, "")), patch.object(ads.store, "save_workspace"), patch.object(ads.store, "get_workspace") as get:
            out = ads.load(START, END)
        get.assert_not_called()
        self.assertEqual(out["rows"], [])
        self.assertFalse(out["meta"]["data_error"])

    def test_invalid_response_is_a_failure_without_fresh_timestamp(self):
        with patch.object(ads, "_read", return_value=({}, "")), patch.object(ads.store, "get_workspace", return_value={}):
            out = ads.load(START, END)
        self.assertTrue(out["meta"]["data_error"])
        self.assertIsNone(out["meta"]["last_synced_at"])

    def test_transient_timeout_retries_once(self):
        with patch("services.ads.meta_ads_service.get_campaign_issues", side_effect=[requests.Timeout(), DATA]) as read:
            self.assertEqual(ads._read(START, END), (DATA, ""))
        self.assertEqual(read.call_count, 2)

    def test_retries_are_bounded_and_errors_are_safe(self):
        for error, attempts in ((requests.Timeout("access_token=secret"), 2), (RuntimeError("access_token=secret"), 1)):
            with self.subTest(error=type(error).__name__), patch("services.ads.meta_ads_service.get_campaign_issues", side_effect=error) as read:
                data, message = ads._read(START, END)
            self.assertIsNone(data)
            self.assertNotIn("secret", message)
            self.assertEqual(read.call_count, attempts)


if __name__ == "__main__":
    unittest.main()
