"""Run from backend/: python -B -m unittest -v test_reach_out_mcp_tools

Uses a temporary database, never app.db.
"""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from services import reach_out_mcp_tools as tool
from services.customer_identity import register_sqlite_functions


class ReachOutMcpToolTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="reach-out-mcp-")
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / "test.db"
        with self.connection() as conn:
            conn.executescript("""
                CREATE TABLE customer_master (
                    id INTEGER PRIMARY KEY, store TEXT, customer_name TEXT, customer_company TEXT,
                    customer_company_override TEXT, communication_preference TEXT, customer_links TEXT);
                CREATE TABLE customer_reach_outs (
                    id INTEGER PRIMARY KEY, customer_id INTEGER, customer_key TEXT, occurred_at TEXT,
                    author_name TEXT, channel TEXT, worked INTEGER, outcome TEXT, notes TEXT,
                    user_id INTEGER, created_at TEXT, created_by TEXT);
                CREATE TABLE customer_reach_out_channels (key TEXT PRIMARY KEY, label TEXT);
                CREATE TABLE customer_reach_out_outcomes (key TEXT PRIMARY KEY, label TEXT, created_by TEXT);
                INSERT INTO customer_reach_out_channels VALUES ('line', 'LINE');
                INSERT INTO customer_reach_out_outcomes VALUES ('ordered', 'Placed Order', 'system');
                INSERT INTO customer_master VALUES
                    (1, 'FAIRE', 'Bella Boutique', 'Bella LLC', NULL, 'Instagram, Email',
                     '{"instagram_link": "https://instagram.com/bella", "second_email": "  ", "website_link": "bella.test"}'),
                    (2, 'IA', 'Rose Shop', 'Rose Co', 'Rose Override', NULL, 'not json'),
                    (3, 'KOS', 'Lily Store', NULL, NULL, '', NULL);
                INSERT INTO customer_reach_outs(id, customer_id, customer_key, occurred_at, author_name, channel, worked, outcome, notes) VALUES
                    (1, 1, 'Bella Boutique', '2026-12-04T14:00:00Z', 'Carol', 'instagram', 1, 'replied', 'Liked new arrivals'),
                    (2, 2, 'Rose Shop', '2026-12-04T15:00:00-05:00', 'carol', 'email', 0, 'no_response', ''),
                    (3, 1, 'Bella Boutique', '2026-12-04T18:00:00Z', 'Carol', 'phone', 1, 'ordered', 'Ordered 6 styles'),
                    (4, 3, 'Lily Store', '2026-12-05T03:00:00Z', 'Emma', 'line', 1, 'sent_info', 'Evening in New York'),
                    (5, NULL, 'Old Name Only', '2026-12-05T16:00:00+05:30', 'Emma', 'sms', 1, 'sent_info', 'Legacy'),
                    (6, 3, 'Lily Store', '2026-11-20T12:00:00Z', 'Emma', 'email', 1, 'replied', 'Out of range');
            """)
        self.patch = patch.object(tool, "get_db", self.connection)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    @contextmanager
    def connection(self, *args, **kwargs):
        conn = sqlite3.connect(self.db)
        conn.row_factory = sqlite3.Row
        register_sqlite_functions(conn)
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def digest(self):
        with self.connection() as conn:
            dump = "\n".join(conn.iterdump())
        return hashlib.sha256(dump.encode()).hexdigest()

    def test_log_uses_local_day_boundaries_and_labels(self):
        out = tool.read({"since": "2026-12-04", "until": "2026-12-04"})
        # Entry 4 is 2026-12-04 22:00 in New York; entry 5 is 2026-12-05 05:30 there.
        # Newest first by real instant: entry 2 (15:00 -05:00) is 20:00 UTC, after entry 3 (18:00 UTC).
        self.assertEqual([e["id"] for e in out["entries"]], [4, 2, 3, 1])
        first = out["entries"][0]
        self.assertEqual((first["day"], first["channel"], first["store"]), ("2026-12-04", "LINE", "KOS"))
        bella = next(e for e in out["entries"] if e["id"] == 3)
        self.assertEqual((bella["outcome"], bella["went_through"], bella["company"]), ("Placed Order", True, "Bella LLC"))
        self.assertTrue(out["read_only"])
        utc = tool.read({"since": "2026-12-05", "until": "2026-12-05", "timezone": "UTC"})
        # Entry 5 (16:00 +05:30) is 10:30 UTC on 5 Dec.
        self.assertEqual([e["id"] for e in utc["entries"]], [5, 4])

    def test_log_filters_and_paging(self):
        out = tool.read({"since": "2026-12-01", "until": "2026-12-06", "author": "CAROL", "worked": True})
        self.assertEqual([e["id"] for e in out["entries"]], [3, 1])
        by_label = tool.read({"since": "2026-12-01", "until": "2026-12-06", "channel": "Instagram"})
        self.assertEqual([e["id"] for e in by_label["entries"]], [1])
        by_store = tool.read({"since": "2026-12-01", "until": "2026-12-06", "store": "faire", "include_notes": False})
        self.assertEqual([e["id"] for e in by_store["entries"]], [3, 1])
        self.assertNotIn("notes", by_store["entries"][0])
        by_name = tool.read({"since": "2026-12-01", "until": "2026-12-06", "customer": "Old Name"})
        legacy = by_name["entries"][0]
        self.assertEqual((legacy["customer_name"], legacy["customer_verified"]), ("Old Name Only", False))
        page = tool.read({"since": "2026-12-01", "until": "2026-12-06", "limit": 2, "offset": 2})
        self.assertEqual((page["total"], len(page["entries"]), page["has_more"]), (5, 2, True))

    def test_scoreboard_counts_per_person_and_day(self):
        out = tool.read({"mode": "scoreboard", "since": "2026-12-04", "until": "2026-12-05"})
        people = {p["reached_out_by"]: p for p in out["people"]}
        self.assertEqual(set(people), {"Carol", "carol", "Emma"})
        carol = people["Carol"]["days"]
        self.assertEqual(carol, [{"day": "2026-12-04", "total": 2, "went_through": 2, "unique_customers": 1,
                                  "by_channel": {"Instagram": 1, "Phone": 1}}])
        emma = {d["day"]: d for d in people["Emma"]["days"]}
        self.assertEqual(emma["2026-12-04"]["by_channel"], {"LINE": 1})
        self.assertEqual(emma["2026-12-05"]["unique_customers"], 1)
        self.assertEqual(out["total_entries"], 5)

    def test_contacts_returns_preferences_and_yes_no_only(self):
        out = tool.read({"mode": "contacts", "customer_ids": [1, 2]})
        bella, rose = out["accounts"]
        self.assertEqual(bella["communication_preference"], ["Instagram", "Email"])
        self.assertEqual(bella["backup_contacts"]["has_instagram"], True)
        self.assertEqual(bella["backup_contacts"]["has_website"], True)
        self.assertEqual(bella["backup_contacts"]["has_second_email"], False)
        self.assertEqual((bella["reach_out_count"], bella["last_channel"]), (2, "Phone"))
        self.assertEqual(rose["company"], "Rose Override")
        self.assertFalse(any(rose["backup_contacts"].values()))
        text = json.dumps(out)
        self.assertNotIn("instagram.com/bella", text)
        self.assertNotIn("bella.test", text)

    def test_never_writes(self):
        before = self.digest()
        for args in ({}, {"mode": "scoreboard"}, {"mode": "contacts", "customer": "a"*2}):
            tool.read(args)
        self.assertEqual(before, self.digest())

    def test_invalid_arguments(self):
        for args in ({"since": "2026-12-05", "until": "2026-12-01"}, {"mode": "contacts"},
                     {"since": "2025-01-01", "until": "2026-12-01"}, {"timezone": "Mars/Base"}, {"delete": True}):
            with self.subTest(args=args), self.assertRaises(ValueError):
                tool.read(args)

    def test_registered_in_connector_as_read_only(self):
        from services import assistant_tool_registry
        schema = next(t for t in assistant_tool_registry.list_tools() if t["name"] == tool.TOOL_NAME)
        self.assertTrue(schema["annotations"]["readOnlyHint"])
        self.assertFalse(schema["annotations"]["destructiveHint"])
        result = assistant_tool_registry.call_tool(tool.TOOL_NAME, {"since": "2026-12-04", "until": "2026-12-04"})
        payload = json.loads(result["content"][0]["text"])
        self.assertEqual(payload["total"], 4)


if __name__ == "__main__":
    unittest.main()
