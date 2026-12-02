import unittest

from services.return_analysis_sheet import _COLUMNS, parse_return_analysis


class ReturnAnalysisSheetTest(unittest.TestCase):
    def setUp(self):
        self.headers = [label for label, _ in _COLUMNS]
        self.row = ["Vendor A", "Style-01", "Product A", "https://example.test/product", "100", "4", "4%", "$1,200", "$48", "4%", "1,000", "20", "2%", "3", "#1001", "1", "$2", "#1002", "1", "#1003"]

    def test_legacy_page_views_contract_and_numeric_values(self):
        result = parse_return_analysis([self.headers, self.row, [], self.row[:4]])
        self.assertEqual(result["ga4_views_label"], "GA4 Page Views")
        self.assertEqual(result["rows"][0]["ga4_page_views"], 1000)
        self.assertEqual(result["rows"][0]["sales"], 1200)
        self.assertEqual(result["rows"][0]["refunded_order_numbers"], "#1001")
        self.assertEqual(result["rows"][1]["sheet_row"], 4)
        self.assertEqual(result["rows"][1]["sold"], 0)

    def test_current_item_views_header_and_reordered_columns(self):
        self.headers[10] = "GA4 Item Views (itemsViewed)"
        order = list(reversed(range(20)))
        result = parse_return_analysis([[self.headers[i] for i in order], [self.row[i] for i in order]])
        self.assertEqual(result["ga4_views_label"], "GA4 Item Views")
        self.assertEqual(result["rows"][0]["vendor"], "Vendor A")
        self.assertEqual(result["rows"][0]["ga4_page_views"], 1000)
        self.assertEqual(result["rows"][0]["ga4_purchases"], 20)
        self.assertEqual(result["rows"][0]["fee_kept_amount"], 2)

    def test_only_normalized_recognized_names_are_accepted(self):
        self.headers[0] = "  VENDOR  "
        self.headers[10] = "GA4  Item Views\n(itemsViewed)"
        self.assertEqual(parse_return_analysis([self.headers, self.row])["rows"][0]["vendor"], "Vendor A")
        self.headers[10] = "GA4 Sessions"
        with self.assertRaises(ValueError):
            parse_return_analysis([self.headers, self.row])

    def test_missing_and_duplicate_columns_remain_invalid(self):
        for headers in (self.headers[:-1], [], [*self.headers[:11], "GA4 Item Views (itemsViewed)", *self.headers[12:]]):
            with self.subTest(headers=headers), self.assertRaises(ValueError):
                parse_return_analysis([headers, self.row])


if __name__ == "__main__":
    unittest.main()
