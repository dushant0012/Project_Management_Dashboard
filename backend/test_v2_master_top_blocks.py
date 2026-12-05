"""The AI master template keeps which optional top blocks each page shows."""
import unittest

from pydantic import ValidationError

from v2.master_template import MasterLook


class TopBlocksTest(unittest.TestCase):
    def test_saved_per_page(self):
        look = MasterLook(topBlocks={"sales": ["stats", "banner"], "content": []})
        self.assertEqual(look.settings()["topBlocks"], {"sales": ["stats", "banner"], "content": []})

    def test_off_by_default(self):
        self.assertEqual(MasterLook().settings()["topBlocks"], {})

    def test_unknown_block_refused(self):
        with self.assertRaises(ValidationError):
            MasterLook(topBlocks={"sales": ["fireworks"]})


class ColumnAndTabLookTest(unittest.TestCase):
    def test_column_value_colour(self):
        look = MasterLook(columns={"stock": {"label": "On hand", "valueColor": "#059668", "valueStyle": "pill"}})
        self.assertEqual(look.settings()["columns"]["stock"]["valueStyle"], "pill")

    def test_bad_colour_refused(self):
        with self.assertRaises(ValidationError):
            MasterLook(columns={"stock": {"valueColor": "green"}})

    def test_popup_tab_rename(self):
        look = MasterLook(design={"popupTabs": [{"id": "work", "label": "Work log"}]})
        self.assertEqual(look.settings()["design"]["popupTabs"][0]["label"], "Work log")


if __name__ == "__main__":
    unittest.main()
