import unittest

from services.viktor.listing_queue.sync import HEADERS, _parse_rows


class ListingQueueSheetParserTest(unittest.TestCase):
    def test_parses_inventory_row_and_rejects_duplicate_key(self):
        values = [
            list(HEADERS),
            [
                "B-1", "Q-1", "vendor.csv", "7", "Adora", "SKU-1", "AD1004",
                "Blue", "14", "XS:2 S:3", "Valid", "Matched", "123 / 456",
                "XS:2 S:3", "No change - quantities match",
                "Vendor update", "Approved", "",
            ],
        ]
        rows = _parse_rows(values)
        self.assertEqual(rows[0]["style"], "AD1004")
        self.assertEqual(rows[0]["source_quantity"], "XS:2 S:3")
        self.assertEqual(rows[0]["current_quantity"], "XS:2 S:3")
        self.assertEqual(rows[0]["proposed_quantity"], "No change - quantities match")

        with self.assertRaisesRegex(ValueError, "duplicate source key"):
            _parse_rows([*values, values[1]])


if __name__ == "__main__":
    unittest.main()
