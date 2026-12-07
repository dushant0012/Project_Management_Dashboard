"""The AI master template's sample page: made-up records with groups, sub-rows and findings."""
import unittest

from v2.sources import SOURCES


class TemplateSampleTest(unittest.TestCase):
    def test_sample_rows(self):
        out = SOURCES["template"].load(limit=10)
        top = [r for r in out["rows"] if r["parent_id"] is None]
        self.assertEqual(len(top), 10)
        self.assertEqual(out["meta"]["total"], 24)
        self.assertTrue(any(r["parent_id"] for r in out["rows"]))
        self.assertTrue(any(r.get("findings") for r in top))

    def test_filters_and_paging(self):
        load = SOURCES["template"].load
        self.assertEqual(load(store_key="TDO")["meta"]["total"], 6)
        self.assertEqual(len([r for r in load(offset=20, limit=10)["rows"] if r["parent_id"] is None]), 4)
        self.assertTrue(all(r["fields"]["stock"] < 10 for r in load(status="problem")["rows"] if r["parent_id"] is None))

    def test_workspace(self):
        ws = SOURCES["template"].workspace()
        self.assertTrue(ws["audits"] and ws["skills"])


if __name__ == "__main__":
    unittest.main()
