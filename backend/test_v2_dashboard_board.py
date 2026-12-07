"""Dashboard tracker regressions: page links and honest source status."""
import copy
import unittest
from unittest.mock import patch

from v2.contract import Source
from v2.sources import SOURCES, ads, board


class DashboardBoardTest(unittest.TestCase):
    def read(self, meta=None, rows=None):
        source = Source(key="test", section="test", load=lambda **_: {
            "rows": [{"id": "1"}] if rows is None else rows, "meta": meta or {},
        })
        with patch.dict(SOURCES, {"test": source}):
            return board._read("test", None)

    def test_existing_content_entry_is_repaired_without_losing_edits(self):
        saved = copy.deepcopy(board._seed())
        content = next(d for d in saved["dashboards"] if d["id"] == "content")
        content.update(page="", owner="Writer", issue="Review pending")
        with patch.object(board.store, "get_workspace", return_value=saved):
            repaired = next(d for d in board._data()["dashboards"] if d["id"] == "content")
        self.assertEqual(repaired["page"], "content")
        self.assertEqual((repaired["owner"], repaired["issue"]), ("Writer", "Review pending"))
        self.assertIn("content", SOURCES)

    def test_real_sample_empty_and_explicit_zero(self):
        self.assertEqual(self.read()[0:2], ("live", 1))
        self.assertEqual(self.read({"supports_sample": True, "sample": False, "sample_note": "demo"})[0], "live")
        self.assertEqual(self.read({"supports_sample": True, "sample": True})[0], "sample")
        self.assertEqual(self.read(rows=[])[0:2], ("empty", 0))
        self.assertEqual(self.read({"total": 0})[0:2], ("empty", 0))

    def test_failed_feeds_do_not_pass_with_cached_records(self):
        for meta in ({"data_error": True}, {"live": {"error": "failed"}},
                     {"live": {"failed": {"store": "failed"}}},
                     {"notice": "Using saved records"}, {"data_warning": True}):
            with self.subTest(meta=meta):
                self.assertEqual(self.read(meta)[0], "warning")
        self.assertEqual(self.read({"data_error": True}, rows=[])[0], "error")

    def test_real_snapshot_is_not_sample(self):
        self.assertEqual(self.read({"is_sample": False, "sample_note": "Real snapshot", "data_warning": True})[0], "warning")

    def test_source_exception_is_contained_and_not_exposed(self):
        def fail(**_):
            raise RuntimeError("https://example.test/?access_token=secret")
        with patch.dict(SOURCES, {"broken": Source(key="broken", section="test", load=fail)}):
            state, count, why = board._read("broken", None)
        self.assertEqual((state, count), ("error", None))
        self.assertNotIn("secret", why)

    def test_ads_reports_failed_refresh_with_saved_records(self):
        cached = {"data": {"campaigns": [{"id": "1", "name": "Saved", "ads": []}]}, "read_at": "2026-12-01", "start": "2026-11-01", "end": "2026-11-30"}
        with patch.object(ads, "_read", return_value=(None, "Unavailable")), patch.object(ads.store, "get_workspace", return_value=cached):
            result = ads.load(start="2026-11-01", end="2026-11-30")
        self.assertTrue(result["meta"]["data_error"])
        self.assertEqual(len(result["rows"]), 1)

    def test_counts_findings_and_pending_health(self):
        items = [board._d(s, s, "test", s) for s in ("live", "warning", "reading", "tool", "not_built")]
        states = {s: (s, 1 if s in {"live", "warning"} else None, "") for s in (d["id"] for d in items)}
        with patch.object(board, "_data", return_value={"dashboards": items}), \
             patch.object(board, "_state", side_effect=lambda d, _: states[d["id"]]), \
             patch.object(board, "_seen", {d["page"]: (float("inf"), states[d["id"]]) for d in items}), \
             patch.object(board, "_reading", {}):
            out = board.load()
        self.assertEqual(out["meta"]["totals"]["needs_work"], 2)
        self.assertEqual(out["meta"]["health_counts"], {"good": 1, "idle": 2, "attention": 1, "problem": 1})
        self.assertTrue(out["meta"]["partial"])
        warning = next(r for r in out["rows"] if r["id"] == "warning")
        self.assertTrue(warning["findings"][0]["fix"])


if __name__ == "__main__":
    unittest.main()
