import asyncio
import inspect
import sqlite3
import unittest
from contextlib import contextmanager
from unittest.mock import patch

from fastapi import HTTPException
from routes.ads import record_content


class AdsRecordContentTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        @contextmanager
        def database(*args, **kwargs):
            yield self.conn
        mocked = patch.object(record_content, "get_db", database)
        mocked.start()
        self.addCleanup(mocked.stop)

    def test_content_is_isolated_by_record_and_tool_and_survives_updates(self):
        with patch.object(record_content, "check_section_access", return_value=True):
            for key in ("campaign:123", "adset:123", "ad:123"):
                record_content.save_record_content(key, record_content.RecordContentUpdate(
                    content_id="builtin-tags", content_kind="tags", value={"selected": [key]}), {"id": 1})
            record_content.save_record_content("campaign:123", record_content.RecordContentUpdate(
                content_id="builtin-notes", content_kind="notes", value={"notes": ["Keep me"]}), {"id": 1})
            record_content.save_record_content("adset:123", record_content.RecordContentUpdate(
                content_id="builtin-tags", content_kind="tags", value={"selected": ["Updated"]}), {"id": 1})
        self.assertEqual(record_content.get_record_content("campaign:123", {})["items"]["builtin-tags"]["value"], {"selected": ["campaign:123"]})
        self.assertEqual(record_content.get_record_content("campaign:123", {})["items"]["builtin-notes"]["value"], {"notes": ["Keep me"]})
        self.assertEqual(record_content.get_record_content("adset:123", {})["items"]["builtin-tags"]["value"], {"selected": ["Updated"]})
        self.assertEqual(record_content.get_record_content("ad:123", {})["items"]["builtin-tags"]["value"], {"selected": ["ad:123"]})

    def test_unsaved_record_is_empty_and_invalid_keys_are_rejected(self):
        self.assertEqual(record_content.get_record_content("campaign:123", {}), {"items": {}})
        for key in ("campaign:123\n", "campaign:", "campaign:12/ads", "unknown:123"):
            with self.subTest(key=key), self.assertRaises(HTTPException) as invalid:
                record_content.get_record_content(key, {})
            self.assertEqual(invalid.exception.status_code, 422)

    def test_view_only_users_cannot_save_and_values_have_a_byte_limit(self):
        payload = record_content.RecordContentUpdate(content_id="tags", content_kind="tags", value={})
        with patch.object(record_content, "check_section_access", return_value=False):
            with self.assertRaises(HTTPException) as forbidden:
                record_content.save_record_content("campaign:123", payload, {"id": 2})
        self.assertEqual(forbidden.exception.status_code, 403)
        payload.value = {"text": "\u20ac" * 40_000}
        with patch.object(record_content, "check_section_access", return_value=True):
            with self.assertRaises(HTTPException) as oversized:
                record_content.save_record_content("campaign:123", payload, {"id": 1})
        self.assertEqual(oversized.exception.status_code, 413)

    def work_entry(self, entry_id, author="Alice", key="campaign:123"):
        return {"id": entry_id, "customer_id": None, "customer_key": key, "author_name": author,
                "channel": "email", "worked": True, "outcome": "replied", "notes": "Follow up",
                "occurred_at": "2026-11-17T12:30:00", "request_id": f"entry-{entry_id}"}

    def save_work(self, entries, base, user=None):
        payload = record_content.RecordContentUpdate(content_id="connected-reachouts", content_kind="reachouts",
                                                     value={"entries": entries}, base_entry_ids=base)
        with patch.object(record_content, "check_section_access", return_value=True):
            return record_content.save_record_content("campaign:123", payload, user or {"id": 1, "role": "admin"})

    def test_work_stale_saves_and_lost_response_retries_do_not_erase_other_entries(self):
        first, second = self.work_entry(1), self.work_entry(2)
        self.save_work([first], [])
        self.save_work([first], [])  # The first response was lost; the same save is safe.
        with self.assertRaises(HTTPException) as stale:
            self.save_work([second], [])
        self.assertEqual(stale.exception.status_code, 409)
        self.save_work([second, first], [1])
        with self.assertRaises(HTTPException) as stale_delete:
            self.save_work([], [1])
        self.assertEqual(stale_delete.exception.status_code, 409)
        self.assertEqual(len(record_content.get_record_content("campaign:123", {})["items"]["connected-reachouts"]["value"]["entries"]), 2)

    def test_work_assignment_and_history_changes_are_enforced_on_the_server(self):
        alice = {"id": 2, "name": "Alice", "role": "user"}
        first = self.work_entry(1)
        self.save_work([first], [], alice)
        for entries in ([], [{**first, "notes": "Changed history"}], [self.work_entry(2, "Bob"), first]):
            with self.subTest(entries=entries), self.assertRaises(HTTPException) as denied:
                self.save_work(entries, [1], alice)
            self.assertEqual(denied.exception.status_code, 403)
        self.save_work([self.work_entry(2, "Customer"), first], [1], alice)
        self.save_work([first], [1, 2])
        self.assertEqual(record_content.get_record_content("campaign:123", {})["items"]["connected-reachouts"]["value"]["entries"], [first])

    def test_work_rejects_invalid_entries_and_wrong_record_links(self):
        first = self.work_entry(1)
        for entries in ([{**first, "customer_key": "ad:123"}], [{**first, "occurred_at": "bad-date"}],
                        [{**first, "notes": "x" * 501}], [first, first], [{**first, "worked": "yes"}]):
            with self.subTest(entries=entries), self.assertRaises(HTTPException) as invalid:
                self.save_work(entries, [])
            self.assertEqual(invalid.exception.status_code, 422)

    def test_real_http_routes_persist_work_for_every_ads_level(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        app = FastAPI()
        app.include_router(record_content.router)
        app.dependency_overrides[record_content.require_records_view] = lambda: {"id": 1, "role": "admin"}
        with patch.object(record_content, "check_section_access", return_value=True), TestClient(app) as client:
            for level in ("campaign", "adset", "ad"):
                key = f"{level}:123"
                url = f"/api/ads/meta/records/{level}%3A123/content"
                entry = self.work_entry(1, key=key)
                response = client.put(url, json={"content_id": "connected-reachouts", "content_kind": "reachouts",
                                                "value": {"entries": [entry]}, "base_entry_ids": []})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(client.get(url).json()["items"]["connected-reachouts"]["value"]["entries"], [entry])


class AdsWorkMetadataPermissionsTests(unittest.TestCase):
    def test_ads_metadata_access_does_not_grant_customer_access_or_admin_actions(self):
        from routes import customer_master

        user = {"id": 7, "role": "user"}
        reads = (customer_master.list_team_members, customer_master.list_reach_out_channels,
                 customer_master.list_reach_out_outcomes)
        writes = (customer_master.add_reach_out_channel, customer_master.add_reach_out_outcome,
                  customer_master.rename_reach_out_outcome)

        def authorize(endpoint):
            guard = inspect.signature(endpoint).parameters["user"].default.dependency
            return asyncio.run(guard(user=user))

        for editable in (False, True):
            with patch("auth.check_section_access", side_effect=lambda _user, section, need_edit=False, *args, **kwargs:
                       section == "ads" and (editable or not need_edit)):
                for endpoint in reads:
                    with self.subTest(editable=editable, endpoint=endpoint.__name__):
                        self.assertEqual(authorize(endpoint), user)
                for endpoint in writes:
                    with self.subTest(editable=editable, endpoint=endpoint.__name__):
                        if editable:
                            self.assertEqual(authorize(endpoint), user)
                        else:
                            with self.assertRaises(HTTPException) as denied:
                                authorize(endpoint)
                            self.assertEqual(denied.exception.status_code, 403)
                for endpoint in (customer_master.list_reach_outs, customer_master.create_reach_out, customer_master.delete_reach_out_channel,
                                 customer_master.delete_reach_out_outcome, customer_master.add_reach_out_assignee):
                    with self.subTest(endpoint=endpoint.__name__), self.assertRaises(HTTPException) as denied:
                        authorize(endpoint)
                    self.assertEqual(denied.exception.status_code, 403)

        with patch("auth.check_section_access", return_value=False):
            for endpoint in reads + writes:
                with self.subTest(endpoint=endpoint.__name__), self.assertRaises(HTTPException) as denied:
                    authorize(endpoint)
                self.assertEqual(denied.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
