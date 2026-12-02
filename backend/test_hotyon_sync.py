import os
import sqlite3
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import hotyon_sync
from routes.merchandising import collections


class HotyonSyncTests(unittest.IsolatedAsyncioTestCase):
    def test_search_uses_current_host_and_returns_handles(self):
        response = Mock()
        response.json.return_value = {"data": {"items": [{"urlName": "dress-one"}]}}
        config = SimpleNamespace(api_key="test-api-key", top_n=10)
        with patch.object(hotyon_sync, "_cfg", return_value=config), \
                patch.object(hotyon_sync.requests, "get", return_value=response) as get:
            self.assertEqual(hotyon_sync.fetch_hotyon_handles("123"), ["dress-one"])
        self.assertTrue(get.call_args.args[0].startswith("https://svc-20-usf.hotyon.com/search?"))
        response.raise_for_status.assert_called_once()

    def test_redaction_survives_database_failure(self):
        with patch.dict(os.environ, {"HOTYON_API_KEY": "current-key-value"}), \
                patch.object(collections, "get_db", side_effect=sqlite3.OperationalError):
            value = collections._redact_hotyon_output(
                "current-key-value https://example.test/search?q=&APIKEY=old%2Bencoded%2Fkey&collection=123"
            )
        self.assertNotIn("current-key-value", value)
        self.assertNotIn("old%2Bencoded%2Fkey", value)
        self.assertIn("&collection=123", value)

    def test_historical_run_masks_all_output_fields(self):
        row = {
            "id": 1, "mode": "update", "status": "failed",
            "started_at": "2026-11-16", "finished_at": "2026-11-16",
            "duration_ms": 100, "triggered_by": "test-user",
            **{key: "https://example.test/search?apiKey=rotated-key&collection=123"
               for key in ("message", "stdout", "stderr")},
        }
        with patch.object(collections, "get_db", side_effect=sqlite3.OperationalError):
            result = collections._serialize_hotyon_run(row)
        for key in ("message", "stdout", "stderr"):
            self.assertNotIn("rotated-key", result[key])
            self.assertIn("apiKey=[redacted]&collection=123", result[key])
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["id"], 1)

    async def test_failed_run_persists_a_redacted_message(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        self.addCleanup(conn.close)
        conn.executescript("""
            CREATE TABLE hotyon_sync_credentials (value TEXT, is_secret INTEGER);
            CREATE TABLE hotyon_sync_runs (
                id INTEGER PRIMARY KEY, mode TEXT, status TEXT, started_at TEXT,
                finished_at TEXT, duration_ms INTEGER, message TEXT,
                stdout TEXT, stderr TEXT, triggered_by TEXT
            );
        """)
        error = RuntimeError("404: https://example.test/search?apiKey=historical-key&collection=123")
        with patch.object(collections, "get_db", return_value=conn), \
                patch.object(collections, "ensure_hotyon_frontend_sync_tables"), \
                patch.object(collections, "_enforce_collection_feature"), \
                patch.object(hotyon_sync, "run_hotyon_sync", side_effect=error):
            result = await collections.run_hotyon_frontend_sync(
                collections.HotyonFrontendSyncRunRequest(mode="update"), {"id": 1}
            )
        self.assertFalse(result["success"])
        stored = conn.execute("SELECT status, message FROM hotyon_sync_runs").fetchone()
        self.assertEqual(stored["status"], "failed")
        self.assertNotIn("historical-key", stored["message"])
        self.assertIn("apiKey=[redacted]", stored["message"])
        self.assertNotIn("historical-key", result["latest"]["message"])


if __name__ == "__main__":
    unittest.main()
