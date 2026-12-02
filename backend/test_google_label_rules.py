import os
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from routes import products


PROM_STAGES = [
    {"name": "TopProm", "tag": "TopProm", "value": "TopProm", "allowed": ["__blank__"]},
    {"name": "BestProm", "tag": "BestProm", "value": "BestProm", "allowed": ["__blank__", "TopProm"]},
    {"name": "PinProm", "tag": "PinProm", "value": "PinProm", "allowed": ["__blank__", "TopProm", "BestProm"]},
]


class GoogleLabelReadTests(unittest.TestCase):
    def test_blank_label_3_is_not_filled_from_label_0(self):
        fields = [
            {"namespace": "mm-google-shopping", "key": "custom_label_0", "value": "BestFormal"},
            {"namespace": "mm-google-shopping", "key": "custom_label_3", "value": ""},
        ]
        label, _source = products._first_matching_google_label(fields, "custom_label_3")
        self.assertEqual(label, "")

    def test_label_3_reads_only_its_own_value(self):
        fields = [
            {"namespace": "mm-google-shopping", "key": "custom_label_0", "value": "BestFormal"},
            {"namespace": "mm-google-shopping", "key": "custom_label_3", "value": "TopProm"},
        ]
        label, _source = products._first_matching_google_label(fields, "custom_label_3")
        self.assertEqual(label, "TopProm")

    def test_nested_json_stays_on_the_requested_key(self):
        fields = [{
            "namespace": "custom",
            "key": "google_labels",
            "value": '{"custom_label_0":"BestFormal","custom_label_3":"PinProm"}',
        }]
        self.assertEqual(products._first_matching_google_label(fields, "custom_label_3")[0], "PinProm")
        self.assertEqual(products._first_matching_google_label(fields, "custom_label_0")[0], "BestFormal")
        only_label_0 = [{
            "namespace": "custom",
            "key": "google_labels",
            "value": '{"custom_label_0":"TopFormal"}',
        }]
        self.assertEqual(products._first_matching_google_label(only_label_0, "custom_label_3")[0], "")

    def test_label_0_alias_still_matches_label_0_only(self):
        fields = [{"namespace": "mm-google-shopping", "key": "google_shopping_label_0", "value": "TopFormal"}]
        self.assertEqual(products._first_matching_google_label(fields, "custom_label_0")[0], "TopFormal")
        self.assertEqual(products._first_matching_google_label(fields, "custom_label_3")[0], "")


class GoogleLabelStageTests(unittest.TestCase):
    def test_each_stage_uses_its_own_tag_and_allowed_values(self):
        value, stage = products._apply_google_label_stages({"bestprom"}, "", PROM_STAGES)
        self.assertEqual((value, stage["name"]), ("BestProm", "BestProm"))

        value, stage = products._apply_google_label_stages({"bestprom"}, "TopProm", PROM_STAGES)
        self.assertEqual((value, stage["name"]), ("BestProm", "BestProm"))

        value, stage = products._apply_google_label_stages({"bestprom", "topprom"}, "BestFormal", PROM_STAGES)
        self.assertIsNone(stage)
        self.assertEqual(value, "BestFormal")

        value, stage = products._apply_google_label_stages({"topprom"}, "", PROM_STAGES)
        self.assertEqual((value, stage["name"]), ("TopProm", "TopProm"))

        value, stage = products._apply_google_label_stages({"pinprom"}, "BestProm", PROM_STAGES)
        self.assertEqual((value, stage["name"]), ("PinProm", "PinProm"))

    def test_a_different_allowed_list_is_honored(self):
        stages = [{"name": "Sale", "tag": "OnSale", "value": "Sale", "allowed": ["Clearance"]}]
        value, stage = products._apply_google_label_stages({"onsale"}, "", stages)
        self.assertIsNone(stage)
        self.assertEqual(value, "")
        value, stage = products._apply_google_label_stages({"onsale"}, "Clearance", stages)
        self.assertEqual((value, stage["name"]), ("Sale", "Sale"))


class GoogleLabelRowTests(unittest.TestCase):
    def test_sync_uses_the_master_products_row(self):
        chosen = products._pick_label_rule_dashboard_row([
            {"id": 1, "vendor": "The Dress Outlet", "tags": "PinProm"},
            {"id": 2, "vendor": "Master Products", "tags": "BestProm,TopProm"},
            {"id": 3, "vendor": "Kos Couture", "tags": "TopProm"},
        ])
        self.assertEqual(chosen["vendor"], "Master Products")
        self.assertEqual(chosen["tags"], "BestProm,TopProm")


class GoogleLabelSyncTests(unittest.TestCase):
    def _database(self):
        directory = tempfile.TemporaryDirectory()
        path = os.path.join(directory.name, "data.db")
        conn = sqlite3.connect(path)
        conn.execute(
            """CREATE TABLE dashboard (
                id INTEGER, style TEXT, vendor TEXT, tags TEXT,
                tdo_admin_link TEXT, wdo_admin_link TEXT, kos_admin_link TEXT, im_admin_link TEXT
            )"""
        )
        conn.execute(
            "INSERT INTO dashboard VALUES (1, '1450', 'The Dress Outlet', 'BestProm,PinProm', ?, '', '', '')",
            ("https://admin.shopify.com/store/x/products/1",),
        )
        conn.execute(
            "INSERT INTO dashboard VALUES (2, '1450', 'Master Products', 'BestProm,TopProm', ?, ?, ?, ?)",
            (
                "https://admin.shopify.com/store/x/products/9",
                "https://admin.shopify.com/store/x/products/8",
                "https://admin.shopify.com/store/x/products/7",
                "https://admin.shopify.com/store/x/products/6",
            ),
        )
        conn.commit()
        conn.close()
        return directory, path

    def test_rejected_value_is_not_written_back(self):
        directory, path = self._database()
        self.addCleanup(directory.cleanup)
        pushed = []
        with patch.object(products.settings, "DATA_DB_PATH", path), \
             patch.object(products, "_live_google_custom_label", return_value={"label": "BestFormal", "error": None}), \
             patch.object(products, "_push_google_label_rule_value", side_effect=lambda *args: pushed.append(args)):
            result = products._sync_style_google_label(
                "1450", "custom_label_3", ["tdo", "wdo", "kos", "im"], PROM_STAGES, {},
            )
        self.assertEqual(result["status"], "skipped")
        self.assertEqual(result["reason"], "Current value not allowed")
        self.assertIsNone(result["label"])
        self.assertEqual([item["store"] for item in result["stores"]], ["tdo", "wdo", "kos", "im"])
        self.assertEqual(pushed, [])

    def test_blank_bestprom_product_is_updated(self):
        directory, path = self._database()
        self.addCleanup(directory.cleanup)
        pushed = []
        with patch.object(products.settings, "DATA_DB_PATH", path), \
             patch.object(products, "_live_google_custom_label", return_value={"label": "", "error": None}), \
             patch.object(products, "_push_google_label_rule_value", side_effect=lambda *args: pushed.append(args)):
            result = products._sync_style_google_label(
                "1450", "custom_label_3", ["tdo"], PROM_STAGES, {},
            )
        self.assertEqual(result["status"], "updated")
        self.assertEqual(result["label"], "BestProm")
        self.assertEqual(result["stores"][0]["from"], "")
        self.assertEqual(result["stores"][0]["to"], "BestProm")
        self.assertEqual(len(pushed), 1)
        self.assertEqual(pushed[0][3]["label"], "BestProm")
        self.assertEqual(pushed[0][3]["key"], "custom_label_3")
