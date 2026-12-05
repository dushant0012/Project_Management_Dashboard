"""Column filters from the table headers cover every row, then the result is paged."""
import json
import unittest

from v2.router import _apply_filters, _parse_filters


def page(n):
    rows = [{"id": str(i), "parent_id": None, "title": f"Shop {i}", "fields": {"spend": i * 10, "store": "WDO" if i % 2 else "KOS"}} for i in range(n)]
    rows.append({"id": "c1", "parent_id": "9", "title": "child", "fields": {"spend": 1}})
    return {"fields": [], "rows": rows, "meta": {"server": True, "total": n}}


class ColumnFilterTest(unittest.TestCase):
    def test_parse_keeps_only_valid(self):
        f = _parse_filters(json.dumps({"spend": {"min": 50, "max": "x"}, "store": {"text": " KOS "}, "bad": 3}))
        self.assertEqual(f, {"spend": {"min": 50}, "store": {"text": "kos"}})
        self.assertEqual(_parse_filters("not json"), {})

    def test_range_over_all_rows_then_paged(self):
        out = _apply_filters(page(200), {"spend": {"min": 1000, "max": 1500}}, 0, 20)
        self.assertEqual(out["meta"]["total"], 51)
        self.assertEqual(len(out["rows"]), 20)

    def test_text_and_children_kept(self):
        out = _apply_filters(page(20), {"name": {"text": "shop 9"}}, 0, 100)
        self.assertEqual([r["id"] for r in out["rows"]], ["9", "c1"])

    def test_blank_values_fail_range(self):
        data = {"rows": [{"id": "a", "parent_id": None, "title": "a", "fields": {"spend": None}}], "meta": {}}
        self.assertEqual(_apply_filters(data, {"spend": {"min": 0}}, 0, None)["meta"]["total"], 0)


if __name__ == "__main__":
    unittest.main()
