import hashlib
import json
import os
import shutil
import sqlite3
import sys
import types
import unittest
import uuid
import requests
from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from services.operations.vendor_tracker_service import _fetch_vendor_coverage_table
from services.freshdesk_service import _fetch_tickets, _parse_ticket, _validation_error_message, enrich_attachment_flags

from services.viktor.vendor_coverage import (
    _activate_source_file,
    _batch_rows,
    _classify_file_row,
    _compact_legacy_xls_rows,
    _reset_vendor_coverage_schema_guard,
    _rollup_verification_status,
    _source_lookup_rows,
    _download_freshdesk_attachment,
    _write_staged_json,
    _upload_viktor_workspace_file,
    _check_batch_shopify,
    _carry_forward_unchanged_verified_changes,
    _compare_change,
    _commit_verified_file,
    _freshness,
    _file_out,
    _locate_latest_freshdesk_attachment,
    _mapped_tabular_rows,
    _parse_file,
    _recover_interrupted_pipeline_runs,
    _vendor_email_directory,
    classify_row,
    create_pipeline_run,
    ensure_vendor_coverage_schema,
    get_overview,
    get_vendor_detail,
    quarantine_legacy_and_stale_source_files,
    register_vendor_coverage_scheduler,
    retry_pipeline_stage,
    run_pipeline,
    refresh_batch_states,
    sale_item_price,
    source_file_download,
    sync_freshdesk_attachments,
    sync_vendor_reference,
    sync_vendor_coverage,
    _upsert_change,
    _verify_staged_file,
    cancel_pipeline_run,
    update_vendor_settings,
    verify_batch,
)
from services.viktor.vendor_coverage_ai import (
    suggest_mapping,
    validate_mapping,
)
from services.viktor.vendor_coverage_stages import FRESHDESK_STAGE, PARSE_STAGE, _code
from services.viktor.listing_queue import client as viktor_client
from services.viktor import vendor_coverage as vendor_coverage_service
from services import assistant_tool_registry, dashboard_mcp_tools


def _tracker(*vendors: str) -> dict:
    return {
        "rows": [
            {
                "sheet_row": index,
                "vendor": vendor,
                "active_products": 4,
                "available_inventory": 9,
                "last_new_listing_added": "2026-10-01",
                "days_since_new_listing": 7,
                "last_large_inventory_movement": "2026-10-02",
                "days_since_movement": 6,
                "inventory_change": "+2",
                "last_listing_updated": "2026-10-03",
                "days_since_listing_update": 5,
                "notes": "reference",
            }
            for index, vendor in enumerate(vendors, start=2)
        ],
        "source": {"tab": "Sheet1", "gid": 0, "synced_at": "2026-10-12T00:00:00+00:00"},
    }


class VendorCoverageParserTests(unittest.TestCase):
    def setUp(self):
        _reset_vendor_coverage_schema_guard()
        vendor_coverage_service._VENDOR_EMAIL_DIRECTORY_STATUS = {"status": "not_loaded"}
        approved_emails = patch(
            "services.viktor.vendor_coverage._approved_vendor_emails",
            return_value={"managed vendor": {"stock@example.com"}},
        )
        approved_emails.start()
        self.addCleanup(approved_emails.stop)
        tracker = patch(
            "services.operations.vendor_tracker_service.get_vendor_coverage_tracker",
            return_value=_tracker("Managed Vendor"),
        )
        tracker.start()
        self.addCleanup(tracker.stop)

    def test_viktor_parser_accepts_utf16_vendor_csv(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        root.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        source = root / "inventory.csv"
        output = root / "output"
        output.mkdir()
        source.write_text(
            "Product Name,Color,2,4,Quantity Available\nM19001,Fuchsia,,2,2\n",
            encoding="utf-16",
        )
        config = {
            "workspace_path": str(source),
            "source": {"file_id": 1, "vendor": "Terani Couture", "sha256": hashlib.sha256(source.read_bytes()).hexdigest()},
            "store": "tdo",
            "inventory_mode": "snapshot",
            "inventory_location_id": "",
            "vendor_names": ["Terani Couture"],
        }
        with patch.dict(os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}):
            exec(PARSE_STAGE, {"CONFIG": config, "json": json})
        payload = json.loads((output / "normalized.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["mapping"]["columns"]["style"], 1)
        self.assertEqual(payload["mapping"]["columns"]["quantity"], 5)
        self.assertEqual(payload["records"][0]["size"], "4")
        self.assertEqual(payload["records"][0]["quantity"], "2")
        first_workspace_json = root / "normalized-1.json"
        self.assertEqual(json.loads(first_workspace_json.read_text(encoding="utf-8"))["source"]["file_id"], 1)
        config["source"] = {**config["source"], "file_id": 2}
        with patch.dict(os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}):
            exec(PARSE_STAGE, {"CONFIG": config, "json": json})
        self.assertEqual(json.loads(first_workspace_json.read_text(encoding="utf-8"))["source"]["file_id"], 1)
        self.assertEqual(json.loads((root / "normalized-2.json").read_text(encoding="utf-8"))["source"]["file_id"], 2)

    def test_viktor_parser_accepts_preloaded_legacy_xls_rows(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        source = root / "inventory.xls"
        source.write_bytes(b"legacy-xls-is-read-by-the-backend")
        config = {
            "workspace_path": str(source),
            "table_rows": [["SKU", "Quantity"], ["A-1", 2]],
            "sheet_name": "Inventory",
            "source": {"file_id": 1, "vendor": "Managed Vendor", "sha256": "a" * 64},
            "store": "tdo",
            "inventory_mode": "snapshot",
            "inventory_location_id": "",
            "vendor_names": ["Managed Vendor"],
        }
        with patch.dict(os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}):
            exec(PARSE_STAGE, {"CONFIG": config, "json": json})
        payload = json.loads((output / "normalized.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["mapping"]["sheet_name"], "Inventory")
        self.assertEqual(payload["records"][0]["sku"], "A-1")

    def test_viktor_parser_extracts_only_trusted_inbound_conversation_inventory(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        source = root / "conversation.json"
        source.write_text(json.dumps({
            "schema_version": 1, "source_kind": "freshdesk_conversation", "vendor": "Managed Vendor",
            "ticket_id": 10, "subject": "Stock update", "messages": [
                {"direction": "outgoing", "trusted_sender": False, "body_text": "SKU: AGENT-1, quantity: 99"},
                {"direction": "incoming", "trusted_sender": True, "body_text": "SKU: VENDOR-1, quantity: 7"},
            ],
        }), encoding="utf-8")
        config = {
            "workspace_path": str(source), "source": {"file_id": 1, "sha256": "a" * 64},
            "store": "tdo", "inventory_mode": "snapshot", "inventory_location_id": "",
            "vendor_names": ["Managed Vendor"], "inventory_related": True,
        }
        with patch.dict(os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}):
            exec(PARSE_STAGE, {"CONFIG": config, "json": json})
        payload = json.loads((output / "normalized.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["records"][0]["sku"], "VENDOR-1")
        self.assertEqual(payload["records"][0]["quantity"], "7")
        self.assertNotIn("AGENT-1", json.dumps(payload["records"]))

    def test_viktor_parser_saves_non_actionable_conversation_for_review(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        source = root / "conversation.json"
        source.write_text(json.dumps({
            "schema_version": 1, "source_kind": "freshdesk_conversation", "vendor": "Managed Vendor",
            "ticket_id": 10, "subject": "Hello", "messages": [
                {"direction": "incoming", "trusted_sender": True, "body_text": "Please call me."},
            ],
        }), encoding="utf-8")
        config = {
            "workspace_path": str(source), "source": {"file_id": 1, "sha256": "a" * 64},
            "store": "tdo", "inventory_mode": "snapshot", "inventory_location_id": "",
            "vendor_names": ["Managed Vendor"], "inventory_related": False,
        }
        with patch.dict(os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}), self.assertRaises(SystemExit):
            exec(PARSE_STAGE, {"CONFIG": config, "json": json})
        payload = json.loads((output / "normalized.json").read_text(encoding="utf-8"))
        self.assertEqual(payload["status"], "review")
        self.assertEqual(payload["records"], [])

    def test_legacy_xls_embedded_size_quantities_are_compacted(self):
        rows = [
            ["Product Name", "", "", ""],
            ["1001", "", "", ""],
            ["", "CHAMPAGNE", "XS:0", "S:2"],
            ["", "SHORT DRESS", "", ""],
            ["1002", "", "", ""],
            ["", "NAVY", "XS:1", "S:0"],
        ]
        self.assertEqual(
            _compact_legacy_xls_rows(rows),
            [
                ["Style", "Color", "XS", "S"],
                ["1001", "CHAMPAGNE", "0", "2"],
                ["1002", "NAVY", "1", "0"],
            ],
        )

    def test_workspace_upload_keeps_each_viktor_script_below_api_limit(self):
        with patch("services.viktor.listing_queue.client.run_script") as run_script:
            _upload_viktor_workspace_file(
                "/work/vendor-coverage/test/source.csv",
                b"Style,Color,XS\n1001,Navy,2\n",
                idempotency_key="test-upload",
            )
        self.assertGreaterEqual(run_script.call_count, 2)
        self.assertTrue(all(len(call.args[0]) < 100_000 for call in run_script.call_args_list))

    def test_viktor_script_poll_retries_transient_network_error(self):
        running = {"id": "run-1", "status": "in_progress", "result": {}}
        completed = {"id": "run-1", "status": "completed", "result": {"exit_code": 0}}
        with patch.object(
            viktor_client,
            "_request",
            side_effect=[(running, 1), viktor_client.ViktorPublicAPIError("temporary timeout"), (completed, 1)],
        ), patch.object(viktor_client, "sleep"):
            result = viktor_client.run_script("print('ok')", idempotency_key="test", timeout_seconds=5)
        self.assertEqual(result["status"], "completed")

    def test_viktor_request_retries_transient_connection_error(self):
        response = types.SimpleNamespace(status_code=200, json=lambda: {"ok": True})
        with patch.object(
            viktor_client.requests,
            "request",
            side_effect=[requests.ConnectionError("temporary DNS failure"), response],
        ) as request, patch.object(viktor_client, "sleep") as sleep:
            payload, _latency = viktor_client._request("GET", "/credits")
        self.assertEqual(payload, {"ok": True})
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(1)

    def test_viktor_artifact_download_retries_transient_connection_error(self):
        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            @staticmethod
            def raise_for_status():
                return None

            @staticmethod
            def iter_content(_size):
                return [b"current-data"]

        response = Response()
        with patch.object(
            viktor_client,
            "_request",
            return_value=({"url": "https://api.viktor.com/files/output"}, 1),
        ), patch.object(
            viktor_client.requests,
            "get",
            side_effect=[requests.ConnectionError("temporary disconnect"), response],
        ) as request, patch.object(viktor_client, "sleep") as sleep:
            content = viktor_client.download_artifact({"id": "file-1"}, max_bytes=100)
        self.assertEqual(content, b"current-data")
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(1)

    def test_staged_json_retries_transient_windows_file_lock(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        root.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        destination = root / "inventory.json"
        real_replace = os.replace
        attempts = 0

        def flaky_replace(source, target):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise PermissionError(5, "temporary scanner lock")
            return real_replace(source, target)

        with patch("services.viktor.vendor_coverage.os.replace", side_effect=flaky_replace), patch(
            "services.viktor.vendor_coverage.time.sleep"
        ) as sleep:
            _write_staged_json(destination, {"status": "current"})
        self.assertEqual(json.loads(destination.read_text(encoding="utf-8")), {"status": "current"})
        self.assertEqual(attempts, 2)
        sleep.assert_called_once_with(0.1)

    def test_freshdesk_validation_error_is_actionable_and_omits_request_url(self):
        class Response:
            status_code = 400

            @staticmethod
            def json():
                return {
                    "description": "Validation failed",
                    "errors": [{
                        "field": "email",
                        "message": "There is no contact matching the given email",
                        "code": "invalid_value",
                    }],
                }

        message = _validation_error_message(Response(), {"email": "vendor@example.com", "api_key": "secret"})
        self.assertEqual(
            message,
            "Freshdesk validation failed: email vendor@example.com: There is no contact matching the given email",
        )
        self.assertNotIn("api_key", message)
        self.assertNotIn("secret", message)

    def test_schema_guard_runs_once_per_database_and_retries_after_failure(self):
        with patch("services.viktor.vendor_coverage.settings.DB_PATH", "C:/tmp/vendor-a.db"), patch(
            "services.viktor.vendor_coverage._ensure_vendor_coverage_schema_unlocked"
        ) as migrate:
            ensure_vendor_coverage_schema()
            ensure_vendor_coverage_schema()
        self.assertEqual(migrate.call_count, 1)

        with patch("services.viktor.vendor_coverage.settings.DB_PATH", "C:/tmp/vendor-b.db"), patch(
            "services.viktor.vendor_coverage._ensure_vendor_coverage_schema_unlocked",
            side_effect=[sqlite3.OperationalError("database is locked"), None],
        ) as migrate:
            with self.assertRaisesRegex(sqlite3.OperationalError, "locked"):
                ensure_vendor_coverage_schema()
            ensure_vendor_coverage_schema()
        self.assertEqual(migrate.call_count, 2)

    def test_schema_includes_viktor_parser_audit_fields(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        source_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_source_files)")}
        source_defaults = {row["name"]: row["dflt_value"] for row in conn.execute("PRAGMA table_info(vendor_source_files)")}
        settings_columns = {row["name"] for row in conn.execute("PRAGMA table_info(vendor_settings)")}
        self.assertTrue({"parser_method", "parser_metadata_json"} <= source_columns)
        self.assertEqual(source_defaults["parser_method"], "'viktor'")
        self.assertIn("parser_mapping_json", settings_columns)
        self.assertTrue(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vendor_coverage_pipeline_runs'").fetchone())
        self.assertFalse(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vendor_coverage_tracker'").fetchone())
        conn.close()

    def test_overview_read_does_not_refresh_batch_state(self):
        class EmptyConnection:
            def execute(self, *_args):
                return self

            def fetchall(self):
                return []

            def fetchone(self):
                return (0,)

        @contextmanager
        def fake_db(*_args, **_kwargs):
            yield EmptyConnection()

        with patch("services.viktor.vendor_coverage.ensure_vendor_coverage_schema"), patch(
            "services.viktor.vendor_coverage.get_db", fake_db
        ), patch("services.viktor.vendor_coverage._source_health", return_value={}), patch(
            "services.viktor.vendor_coverage.refresh_batch_states",
            side_effect=AssertionError("read endpoint attempted a database write"),
        ):
            result = get_overview()
        self.assertEqual(result["summary"]["vendors"], 0)

    def test_overview_counts_open_styles_and_colors_for_all_work_types(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_source_files(
                source_key,vendor_name,original_name,stored_path,sha256,parse_status
            ) VALUES ('freshdesk:1','Managed Vendor','inventory.csv','vendor-coverage/inventory.csv',printf('%064d',1),'parsed');
            INSERT INTO vendor_work_batches(batch_key,source_file_id,vendor_name,work_type)
            VALUES ('batch:1',1,'Managed Vendor','inventory_update');
            INSERT INTO vendor_expected_changes(
                change_key,batch_id,style,color,change_type,field_name,verification_status
            ) VALUES
                ('change:1',1,'S1','Red','inventory_update','inventory_quantity','not_checked'),
                ('change:2',1,'S1','Blue','inventory_update','inventory_quantity','not_checked'),
                ('change:3',1,'S2','Green','inventory_update','inventory_quantity','verified');
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage._source_health", return_value={}):
            vendor = get_overview()["vendors"][0]
        self.assertEqual((vendor["open_styles"], vendor["open_colors"]), (1, 2))
        self.assertEqual((vendor["new_styles"], vendor["new_colors"]), (0, 0))
        conn.close()

    def test_overview_shows_downloaded_staging_file_before_final_commit(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        uploads = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        stored_path = "vendor-coverage/10/inventory.xls"
        source = uploads / stored_path
        source.parent.mkdir(parents=True)
        source.write_bytes(b"inventory")
        self.addCleanup(shutil.rmtree, uploads, True)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.execute("INSERT INTO vendor_settings(canonical_name) VALUES ('Managed Vendor')")
        conn.execute(
            """
            INSERT INTO vendor_source_files(
                id,source_key,source_type,ticket_id,vendor_name,original_name,stored_path,sha256,parse_status
            ) VALUES (1,'freshdesk:10:7:digest','freshdesk',10,'Managed Vendor','inventory.xls',?,?, 'staging')
            """,
            (stored_path, hashlib.sha256(source.read_bytes()).hexdigest()),
        )
        conn.execute(
            """
            INSERT INTO vendor_coverage_events(vendor_name,event_type,message,metadata_json)
            VALUES ('Managed Vendor','source_lookup','not_found',?)
            """,
            (json.dumps({"reason": "Verified Sheet email is not a Freshdesk contact or has no tickets."}),),
        )
        conn.commit()
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage.settings.UPLOADS_DIR", str(uploads)), patch(
            "services.viktor.vendor_coverage._vendor_reference", return_value=_tracker("Managed Vendor")
        ), patch(
            "services.viktor.vendor_coverage._approved_vendor_emails",
            return_value={"managed vendor": {"stock@example.com"}},
        ), patch("services.viktor.vendor_coverage._source_health", return_value={}):
            vendor = get_overview()["vendors"][0]
            downloaded, filename = source_file_download(1)

        self.assertEqual((vendor["files"], vendor["latest_file"], vendor["status"]), (1, "inventory.xls", "received"))
        self.assertEqual(vendor["latest_failure"], "Verified Sheet email is not a Freshdesk contact or has no tickets.")
        self.assertEqual((downloaded, filename), (source.resolve(), "inventory.xls"))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_work_batches").fetchone()[0], 0)
        conn.close()

    def test_overview_and_vendor_run_require_both_sheet_sources(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_settings(canonical_name) VALUES
                ('Managed Vendor'),('Sheet Only Vendor');
        """)
        approved = {"managed vendor": {"stock@example.com"}}
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage._approved_vendor_emails", return_value=approved), patch(
            "services.viktor.vendor_coverage._source_health", return_value={}
        ), patch(
            "services.viktor.vendor_coverage._vendor_reference",
            return_value={"rows": _tracker("Managed Vendor", "Sheet Only Vendor")["rows"]},
        ):
            overview = get_overview()
            with self.assertRaisesRegex(ValueError, "approved in both"):
                create_pipeline_run(vendor="Sheet Only Vendor")
            run = create_pipeline_run(vendor="Managed Vendor")

        self.assertEqual([vendor["vendor"] for vendor in overview["vendors"]], ["Managed Vendor"])
        self.assertTrue(overview["vendors"][0]["has_sender_email"])
        self.assertEqual(overview["summary"]["vendors"], 1)
        self.assertEqual(run["vendor_name"], "Managed Vendor")
        conn.close()

    def test_freshdesk_sync_persists_normalized_ticket_recipients(self):
        parsed = _parse_ticket(
            {
                "id": 1, "status": 2, "priority": 1, "created_at": "2026-10-08T10:00:00Z",
                "to_emails": ["Sales@Example.com", " info@example.com ", "sales@example.com"],
            },
            {},
            {},
        )
        self.assertEqual(parsed["recipient_emails_json"], '["info@example.com", "sales@example.com"]')

    def test_freshdesk_ticket_insert_writes_recipient_column(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("""
            CREATE TABLE freshdesk_tickets (
                id INTEGER PRIMARY KEY,subject TEXT,description_text TEXT,status INTEGER,status_label TEXT,
                priority INTEGER,priority_label TEXT,source INTEGER,type TEXT,category TEXT,
                agent_id INTEGER,agent_name TEXT,group_id INTEGER,requester_id INTEGER,requester_email TEXT,
                tags TEXT,created_at TEXT,updated_at TEXT,first_responded_at TEXT,resolved_at TEXT,closed_at TEXT,
                first_response_secs INTEGER,resolution_secs INTEGER,csat_rating INTEGER,escalated INTEGER,
                support_email TEXT,recipient_emails_json TEXT,group_name TEXT,email_config_id INTEGER,synced_at TEXT
            )
        """)
        ticket = {
            "id": 2, "subject": "Inventory", "status": 2, "priority": 1,
            "created_at": "2026-10-08T10:00:00Z", "to_emails": ["sales@example.com"],
        }
        with patch("services.freshdesk_service._paginate", return_value=[ticket]):
            self.assertEqual(_fetch_tickets(conn, "2026-10-01T00:00:00Z", {}, {}), 1)
        self.assertEqual(conn.execute("SELECT recipient_emails_json FROM freshdesk_tickets").fetchone()[0], '["sales@example.com"]')
        conn.close()

    def test_attachment_enrichment_matches_actual_ticket_recipient(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("""
            CREATE TABLE freshdesk_tickets (
                id INTEGER PRIMARY KEY,support_email TEXT,recipient_emails_json TEXT,created_at TEXT,
                has_attachments INTEGER,attachment_kind TEXT
            )
        """)
        conn.execute(
            "INSERT INTO freshdesk_tickets VALUES (1,'info@example.com','[\"sales@example.com\"]',?,NULL,NULL)",
            (datetime.now(timezone.utc).isoformat(),),
        )
        with patch("services.freshdesk_service.ticket_attachment_info", return_value=(True, "doc")):
            result = enrich_attachment_flags(conn, inboxes=("sales@example.com",), window_days=30, max_workers=1)
        self.assertEqual((result["checked"], result["flagged"]), (1, 1))
        self.assertEqual(conn.execute("SELECT has_attachments FROM freshdesk_tickets").fetchone()[0], 1)
        conn.close()

    def test_quarantine_keeps_only_latest_canonical_vendor_source_feed(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_settings(canonical_name,aliases_json)
            VALUES ('Sydney''s Closet','["Sydneys Closet"]');
            INSERT INTO vendor_source_files(
                id,source_key,source_type,ticket_id,vendor_name,original_name,stored_path,sha256,
                received_at,parse_status
            ) VALUES
                (1,'freshdesk:1:1:download','freshdesk',1,'Sydney''s Closet','SC_Inventory_Export.csv',NULL,NULL,
                 '2026-10-05T10:00:00Z','error'),
                (2,'freshdesk:2:2:old','freshdesk',2,'Sydneys Closet','SC_Inventory_Export.csv',
                 'vendor-coverage/2/2_SC_Inventory_Export.csv',printf('%064d',0),
                 '2026-10-06T10:00:00Z','parsed'),
                (3,'freshdesk:3:3:new','freshdesk',3,'Sydney''s Closet','SC Inventory Export.csv',
                 'vendor-coverage/3/3_SC_Inventory_Export.csv',printf('%064d',1),
                 '2026-10-07T10:00:00Z','parsed'),
                (4,'freshdesk:4:4:failed','freshdesk',4,'Sydney''s Closet','SC Inventory Export.csv',
                 'vendor-coverage/4/4_SC_Inventory_Export.csv',printf('%064d',2),
                 '2026-10-08T10:00:00Z','error'),
                (5,'freshdesk:3:5:sibling','freshdesk',3,'Sydney''s Closet','SC Sizes.csv',
                 'vendor-coverage/3/5_SC_Sizes.csv',printf('%064d',3),
                 '2026-10-07T10:00:00Z','parsed');
            INSERT INTO vendor_work_batches(id,batch_key,source_file_id,vendor_name,status,excluded)
            VALUES (1,'old-legacy',1,'Sydney''s Closet','needs_review',0),
                   (2,'old-digest',2,'Sydneys Closet','needs_review',0),
                   (3,'new-digest',3,'Sydney''s Closet','needs_review',0),
                   (4,'old-listing-queue',NULL,'Sydney''s Closet','needs_review',0);
            INSERT INTO vendor_expected_changes(
                id,change_key,batch_id,change_type,field_name,approval_status,verification_status
            ) VALUES (1,'legacy-change',1,'inventory_update','inventory_quantity','pending','not_checked'),
                     (2,'old-change',2,'inventory_update','inventory_quantity','pending','not_checked'),
                     (3,'new-change',3,'inventory_update','inventory_quantity','pending','not_checked'),
                     (4,'orphan-change',4,'inventory_update','inventory_quantity','pending','not_checked');
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch(
            "services.viktor.vendor_coverage._vendor_reference",
            return_value={"rows": _tracker("Sydney's Closet")["rows"]},
        ):
            result = quarantine_legacy_and_stale_source_files()
        self.assertEqual(result["legacy"]["files"], 1)
        self.assertEqual(result["orphaned_batches"]["batches"], 1)
        self.assertEqual(result["superseded"]["files"], 1)
        states = conn.execute("SELECT id,parse_status FROM vendor_source_files ORDER BY id").fetchall()
        self.assertEqual(
            [(row["id"], row["parse_status"]) for row in states],
            [(1, "ignored"), (2, "superseded"), (3, "parsed"), (4, "error"), (5, "parsed")],
        )
        self.assertEqual(
            conn.execute("SELECT vendor_name FROM vendor_source_files WHERE id=2").fetchone()[0],
            "Sydney's Closet",
        )
        self.assertEqual(
            [row[0] for row in conn.execute("SELECT excluded FROM vendor_work_batches ORDER BY id")],
            [1, 1, 0, 1],
        )
        self.assertEqual(
            [row[0] for row in conn.execute("SELECT approval_status FROM vendor_expected_changes ORDER BY id")],
            ["excluded", "excluded", "pending", "excluded"],
        )
        conn.close()

    def test_batch_rows_excludes_quarantined_batches_and_limits_change_preview(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            CREATE TABLE viktor_product_activity (id INTEGER PRIMARY KEY,status TEXT);
            INSERT INTO vendor_source_files(
                id,source_key,source_type,ticket_id,vendor_name,original_name,stored_path,sha256,parse_status
            ) VALUES (
                1,'freshdesk:1:1:digest','freshdesk',1,'Managed Vendor','inventory.csv',
                'vendor-coverage/1/inventory.csv',printf('%064d',1),'parsed'
            );
            INSERT INTO vendor_work_batches(id,batch_key,source_file_id,vendor_name,status,excluded)
            VALUES (1,'active',1,'Managed Vendor','needs_review',0),
                   (2,'excluded',1,'Managed Vendor','should-stay',1);
            WITH RECURSIVE seq(n) AS (
                SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<300
            )
            INSERT INTO vendor_expected_changes(
                change_key,batch_id,source_row,change_type,field_name,baseline_status,
                verification_status,issue_code,approval_status,execution_status
            )
            SELECT 'change-'||n,1,CAST(n AS TEXT),'inventory_update','inventory_quantity',
                   CASE WHEN n<=10 THEN 'mismatch' WHEN n<=40 THEN 'match' ELSE 'not_checked' END,
                   CASE WHEN n<=20 THEN 'verified' ELSE 'not_checked' END,
                   CASE WHEN n<=5 THEN 'missing_sku' ELSE NULL END,
                   'pending',CASE WHEN n<=30 THEN 'completed' ELSE 'not_started' END
              FROM seq;
            INSERT INTO vendor_expected_changes(
                change_key,batch_id,source_row,change_type,field_name
            ) VALUES ('excluded-change',2,'1','inventory_update','inventory_quantity');
        """)
        with patch("services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",)):
            preview = _batch_rows(conn, "Managed Vendor", change_limit=250)
            full = _batch_rows(conn, "Managed Vendor", batch_id=1, change_limit=None)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ):
            refresh_batch_states()
        self.assertEqual([row["id"] for row in preview], [1])
        self.assertEqual(len(preview[0]["changes"]), 250)
        self.assertTrue(preview[0]["changes_truncated"])
        self.assertEqual(preview[0]["changes_returned"], 250)
        self.assertEqual(
            preview[0]["counts"],
            {
                "changes": 300, "comparison_total": 300, "baseline_checked": 40,
                "baseline_matches": 30, "baseline_mismatches": 10, "baseline_missing": 0,
                "baseline_errors": 0, "baseline_blocked": 5, "baseline_pending": 260,
                "verified": 20, "issues": 5, "executed": 30,
            },
        )
        self.assertEqual(preview[0]["comparison_status"], "blocked")
        self.assertEqual(len(full[0]["changes"]), 300)
        self.assertFalse(full[0]["changes_truncated"])
        self.assertEqual(conn.execute("SELECT status FROM vendor_work_batches WHERE id=2").fetchone()[0], "should-stay")
        conn.close()

    def test_coverage_tracker_api_fallback_reads_configured_sheet1_only(self):
        with patch("services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_ID", "sheet-id"), patch(
            "services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_GID", 0
        ), patch("services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_TAB", "Sheet1"), patch(
            "services.operations.vendor_tracker_service.requests.get", side_effect=requests.RequestException("private")
        ), patch("services.operations.vendor_tracker_service.read_sheet", return_value=[["Vendor"], ["Managed Vendor"]]) as read:
            headers, rows, connection, tab, gid = _fetch_vendor_coverage_table()
        read.assert_called_once_with("sheet-id", "'Sheet1'!A:K")
        self.assertEqual((headers, rows, connection, tab, gid), (["Vendor"], [["Managed Vendor"]], "Google Sheets API", "Sheet1", 0))

    def test_coverage_tracker_uses_sheet2_when_sheet1_is_empty(self):
        with patch("services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_ID", "sheet-id"), patch(
            "services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_GID", 0
        ), patch("services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_TAB", "Sheet1"), patch(
            "services.operations.vendor_tracker_service.requests.get", side_effect=requests.RequestException("private")
        ), patch(
            "services.operations.vendor_tracker_service.read_sheet",
            side_effect=[[], [["Vendor"], ["Managed Vendor"]]],
        ) as read, patch(
            "services.operations.vendor_tracker_service.get_sheet_id_by_title", return_value=456,
        ):
            headers, rows, connection, tab, gid = _fetch_vendor_coverage_table()
        self.assertEqual(
            read.call_args_list,
            [unittest.mock.call("sheet-id", "'Sheet1'!A:K"), unittest.mock.call("sheet-id", "'Sheet2'!A:K")],
        )
        self.assertEqual((headers, rows, connection, tab, gid), (["Vendor"], [["Managed Vendor"]], "Google Sheets API", "Sheet2", 456))

    def test_coverage_tracker_uses_sheet2_when_sheet1_csv_is_empty(self):
        response = types.SimpleNamespace(text="Vendor\n", raise_for_status=lambda: None)
        with patch("services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_ID", "sheet-id"), patch(
            "services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_GID", 0
        ), patch("services.operations.vendor_tracker_service.settings.VENDOR_COVERAGE_TRACKER_SHEET_TAB", "Sheet1"), patch(
            "services.operations.vendor_tracker_service.requests.get", return_value=response
        ), patch(
            "services.operations.vendor_tracker_service.read_sheet",
            side_effect=[[], [["Vendor"], ["Managed Vendor"]]],
        ) as read, patch(
            "services.operations.vendor_tracker_service.get_sheet_id_by_title", return_value=456,
        ):
            headers, rows, connection, tab, gid = _fetch_vendor_coverage_table()
        self.assertEqual(read.call_count, 2)
        self.assertEqual((headers, rows, connection, tab, gid), (["Vendor"], [["Managed Vendor"]], "Google Sheets API", "Sheet2", 456))

    def test_viktor_mapping_expands_size_matrix_without_inventing_rows(self):
        content = b"Product Name,Color,2,4\nM100,Black,1,\nM101,Red,0,2\n"
        mapping = {
            "sheet_name": "CSV", "header_row": 1, "data_start_row": 2,
            "columns": {"style": 1, "color": 2},
            "size_columns": [{"column": 3, "size": "2"}, {"column": 4, "size": "4"}],
            "work_type": "inventory_update", "confidence": 0.98, "warnings": [],
        }
        preview = [{"name": "CSV", "total_rows": 4, "total_columns": 4, "rows": []}]
        self.assertEqual(validate_mapping(mapping, preview)["columns"], {"style": 1, "color": 2})
        with patch.object(Path, "read_bytes", return_value=content):
            headers, rows = _mapped_tabular_rows(Path("matrix.csv"), mapping)
        self.assertEqual(headers, ["style", "color", "size", "quantity"])
        self.assertEqual(
            [(row["style"], row["color"], row["size"], row["quantity"]) for row in rows],
            [("M100", "Black", "2", "1"), ("M101", "Red", "2", "0"), ("M101", "Red", "4", "2")],
        )

    def test_viktor_mapping_rejects_unseen_sheet_and_low_level_bad_columns(self):
        preview = [{"name": "Inventory", "total_rows": 10, "total_columns": 5, "rows": []}]
        mapping = {
            "sheet_name": "Missing", "header_row": 1, "data_start_row": 2,
            "columns": {"style": 1}, "size_columns": [],
            "work_type": "inventory_update", "confidence": 0.9, "warnings": [],
        }
        with self.assertRaisesRegex(ValueError, "sheet"):
            validate_mapping(mapping, preview)
        mapping["sheet_name"] = "Inventory"
        mapping["columns"] = {"style": 99}
        with self.assertRaisesRegex(ValueError, "outside"):
            validate_mapping(mapping, preview)

    def test_viktor_mapping_uses_strict_json_response(self):
        preview = [{"name": "Inventory", "total_rows": 10, "total_columns": 4, "rows": []}]
        response = {
            "model": "viktor",
            "choices": [{"message": {"content": "```json\n" + json.dumps({
                "sheet_name": "Inventory", "header_row": 1, "data_start_row": 2,
                "columns": {"style": 1, "color": 2, "quantity": 3},
                "size_columns": [], "work_type": "inventory_update",
                "confidence": 0.93, "warnings": [],
            }) + "\n```"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5},
        }
        with patch("services.viktor.vendor_coverage_ai.create_chat_completion", return_value=response) as complete, patch(
            "services.viktor.vendor_coverage_ai.track_ai_call"
        ) as track:
            mapping = suggest_mapping(vendor="Vendor", filename="inventory.xlsx", preview=preview, digest="a" * 64)
        self.assertEqual(mapping["columns"]["quantity"], 3)
        self.assertEqual(mapping["confidence"], 0.93)
        self.assertEqual(complete.call_args.kwargs["idempotency_key"], "vendor-coverage-parse-" + "a" * 40)
        track.assert_called_once()

    def test_freshdesk_api_locator_uses_exact_email_inbox_and_newest_attachment(self):
        class FakeFreshdesk:
            @staticmethod
            def _paginate(path, params):
                self.assertEqual(path, "/api/v2/tickets")
                self.assertEqual(params["email"], "stock@managedvendor.com")
                self.assertNotIn("updated_since", params)
                return iter([
                    {"id": 30, "updated_at": "2026-10-08T13:00:00Z"},
                    {"id": 20, "updated_at": "2026-10-08T12:00:00Z"},
                    {"id": 10, "updated_at": "2026-10-08T11:00:00Z"},
                ])

        tickets = {
            30: ({"id": 30, "to_emails": ["sales@example.com"]}, [{
                "id": 9, "name": "wrong-sender.csv", "__sender_email": "other@example.com",
                "__recipient_emails": ["sales@example.com"], "__received_at": "2026-10-08T13:00:00Z",
            }]),
            20: ({"id": 20, "to_emails": ["other@example.com"]}, [{
                "id": 8, "name": "newest.csv", "__sender_email": "stock@managedvendor.com",
                "__recipient_emails": ["other@example.com"], "__received_at": "2026-10-08T12:00:00Z",
            }]),
            10: ({"id": 10, "to_emails": ["Sales <sales@example.com>"]}, [{
                "id": 7, "name": "inventory.csv", "__sender_email": "stock@managedvendor.com",
                "__recipient_emails": [], "__received_at": "2026-10-08T10:00:00Z",
            }]),
        }
        with patch(
            "services.viktor.vendor_coverage._freshdesk_ticket_attachments",
            side_effect=lambda _fd, ticket_id: tickets[ticket_id],
        ):
            located = _locate_latest_freshdesk_attachment(
                FakeFreshdesk(), sender_emails=["stock@managedvendor.com"],
                allowed_inboxes={"sales@example.com"}, email_configs={}, newer_than=None,
            )
        self.assertIsNotNone(located)
        self.assertEqual((located[0]["id"], located[1]["id"]), (10, 7))

    def test_freshdesk_locator_skips_rejected_email_and_checks_the_next_email(self):
        class FakeFreshdesk:
            @staticmethod
            def _paginate(_path, params):
                def rows():
                    if params["email"] == "bad@vendor.com":
                        raise ValueError(
                            "Freshdesk validation failed: email bad@vendor.com: There is no contact matching the given email"
                        )
                    yield {"id": 10, "updated_at": "2026-10-08T11:00:00Z"}
                return rows()

        ticket = {"id": 10, "to_emails": ["Sales <sales@example.com>"]}
        attachment = {
            "id": 7, "name": "inventory.csv", "__sender_email": "stock@vendor.com",
            "__recipient_emails": [], "__received_at": "2026-10-08T10:00:00Z",
        }
        diagnostics = {}
        with patch(
            "services.viktor.vendor_coverage._freshdesk_ticket_attachments",
            return_value=(ticket, [attachment]),
        ):
            located = _locate_latest_freshdesk_attachment(
                FakeFreshdesk(), sender_emails=["bad@vendor.com", "stock@vendor.com"],
                allowed_inboxes={"sales@example.com"}, email_configs={}, newer_than=None,
                diagnostics=diagnostics,
            )
        self.assertIsNotNone(located)
        self.assertEqual(diagnostics["rejected_emails"], ["bad@vendor.com"])
        self.assertEqual(diagnostics["inbox_matched_attachments"], 1)

    def test_scheduler_recovers_interrupted_runs_without_immediate_sync(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
            conn.execute(
                """
                INSERT INTO vendor_coverage_pipeline_runs(scope,status,current_stage,stages_json)
                VALUES ('all','running','freshdesk',?)
                """,
                (json.dumps([
                    {"id": "freshdesk", "status": "running", "message": "Working"},
                    {"id": "parse", "status": "pending", "message": "Waiting"},
                    {"id": "shopify", "status": "pending", "message": "Waiting"},
                ]),),
            )
            self.assertEqual(_recover_interrupted_pipeline_runs(), 1)
            recovered = conn.execute(
                "SELECT status,current_stage,error,stages_json FROM vendor_coverage_pipeline_runs"
            ).fetchone()

            class Scheduler:
                def __init__(self):
                    self.jobs = []

                def add_job(self, *args, **kwargs):
                    self.jobs.append((args, kwargs))

            scheduler = Scheduler()
            register_vendor_coverage_scheduler(scheduler)

        self.assertEqual(recovered["status"], "failed")
        self.assertIsNone(recovered["current_stage"])
        self.assertEqual(recovered["error"], "Server restarted before the pipeline completed")
        stages = json.loads(recovered["stages_json"])
        self.assertEqual([stage["status"] for stage in stages], ["failed", "skipped", "skipped"])
        self.assertEqual(len(scheduler.jobs), 1)
        self.assertNotIn("next_run_time", scheduler.jobs[0][1])

    def test_cancel_running_pipeline_stops_current_stage_and_can_resume(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        stages = [
            {
                "id": "freshdesk", "label": "Freshdesk attachment", "status": "success",
                "message": "Found one attachment", "details": {"file_ids": [7]},
            },
            {"id": "parse", "label": "Viktor JSON", "status": "running", "message": "Parsing"},
            {"id": "shopify", "label": "Verify and commit", "status": "pending", "message": "Waiting"},
        ]
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
            run_id = conn.execute(
                """
                INSERT INTO vendor_coverage_pipeline_runs(scope,status,current_stage,stages_json)
                VALUES ('all','running','parse',?)
                """,
                (json.dumps(stages),),
            ).lastrowid

            requested = cancel_pipeline_run(run_id, actor={"id": 9, "name": "Tester"})
            self.assertEqual(requested["status"], "cancelling")
            self.assertEqual(requested["cancelled_by_name"], "Tester")

            stopped = run_pipeline(run_id)
            self.assertEqual(stopped["status"], "cancelled")
            self.assertIsNone(stopped["current_stage"])
            self.assertEqual(
                [stage["status"] for stage in stopped["stages"]],
                ["success", "cancelled", "skipped"],
            )

            retried = retry_pipeline_stage(run_id, "parse", actor={"id": 9, "name": "Tester"})
            self.assertEqual((retried["status"], retried["current_stage"]), ("queued", "parse"))
            self.assertEqual(
                [stage["status"] for stage in retried["stages"]],
                ["success", "pending", "pending"],
            )
            self.assertIsNone(retried["cancel_requested_at"])
            self.assertIsNone(retried["cancelled_at"])

            queued_stop = cancel_pipeline_run(run_id, actor={"id": 9, "name": "Tester"})
            self.assertEqual(queued_stop["status"], "cancelled")
            self.assertEqual(
                [stage["status"] for stage in queued_stop["stages"]],
                ["success", "cancelled", "skipped"],
            )
            self.assertEqual(cancel_pipeline_run(run_id)["status"], "cancelled")
        conn.close()

    def test_retry_partially_failed_shopify_stage(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        stages = [
            {"id": "freshdesk", "status": "partial", "details": {"file_ids": [7]}},
            {"id": "parse", "status": "success", "details": {"staged_file_ids": [7]}},
            {"id": "shopify", "status": "partial", "details": {"failed": 1}},
        ]
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
            run_id = conn.execute(
                "INSERT INTO vendor_coverage_pipeline_runs(scope,status,stages_json) VALUES ('all','partial',?)",
                (json.dumps(stages),),
            ).lastrowid
            retried = retry_pipeline_stage(run_id, "shopify")
        self.assertEqual((retried["status"], retried["current_stage"]), ("queued", "shopify"))
        self.assertEqual([stage["status"] for stage in retried["stages"]], ["partial", "success", "pending"])
        conn.close()

    def test_retry_failed_parse_reuses_freshdesk_result_and_continues_to_shopify(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        @contextmanager
        def fake_sync_context():
            yield

        stages = [
            {
                "id": "freshdesk", "label": "Freshdesk attachment", "status": "success",
                "message": "Found one attachment", "details": {"file_ids": [7], "new_file_ids": [7]},
            },
            {
                "id": "parse", "label": "Parse and store", "status": "failed",
                "message": "Parser failed", "error": "Parser failed", "details": {"errors": ["Parser failed"]},
            },
            {"id": "shopify", "label": "Compare with Shopify", "status": "skipped", "message": "Skipped"},
        ]
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
            conn.execute(
                """
                INSERT INTO vendor_source_files(
                    id,source_key,source_type,vendor_name,original_name,stored_path,sha256,parse_status
                ) VALUES (7,'freshdesk:7','freshdesk','Managed Vendor','inventory.csv',
                          'vendor-coverage/7/inventory.csv',printf('%064d',7),'error')
                """
            )
            run_id = conn.execute(
                """
                INSERT INTO vendor_coverage_pipeline_runs(
                    scope,vendor_name,status,stages_json,error,completed_at
                ) VALUES ('vendor','Managed Vendor','failed',?,'Parser failed',datetime('now'))
                """,
                (json.dumps(stages),),
            ).lastrowid
            retried = retry_pipeline_stage(run_id, "parse", actor={"id": 9, "name": "Tester"})
            self.assertEqual((retried["status"], retried["current_stage"]), ("queued", "parse"))
            self.assertEqual([stage["status"] for stage in retried["stages"]], ["success", "pending", "pending"])

            processed = {
                "checked": 1, "parsed": 1, "reviewed": 0, "reused": 0, "failed": 0,
                "successful_file_ids": [7], "json_paths": ["vendor-coverage/7/inventory.csv.json"],
                "errors": [],
            }
            with patch("services.viktor.vendor_coverage.background_sync_context", fake_sync_context), patch(
                "services.viktor.vendor_coverage.sync_freshdesk_attachments"
            ) as freshdesk_sync, patch(
                "services.viktor.vendor_coverage._process_source_files", return_value=processed
            ), patch(
                "services.viktor.vendor_coverage._verify_staged_file",
                return_value={"verification": {"checked": 1, "verified": 1}},
            ), patch(
                "services.viktor.vendor_coverage._commit_verified_file",
                return_value={"changes": 1},
            ):
                finished = run_pipeline(run_id)

        freshdesk_sync.assert_not_called()
        self.assertEqual(finished["status"], "success")
        self.assertEqual([stage["status"] for stage in finished["stages"]], ["success", "success", "success"])
        conn.close()

    def test_retry_failed_parse_rejects_attachment_reassigned_to_another_vendor(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        stages = [
            {"id": "freshdesk", "status": "success", "details": {"file_ids": [7]}},
            {"id": "parse", "status": "failed", "error": "Parser failed"},
            {"id": "shopify", "status": "skipped"},
        ]
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
            conn.execute(
                """
                INSERT INTO vendor_source_files(
                    id,source_key,source_type,vendor_name,original_name,stored_path,sha256,parse_status
                ) VALUES (7,'freshdesk:7','freshdesk','Other Vendor','inventory.csv',
                          'vendor-coverage/7/inventory.csv',printf('%064d',7),'error')
                """
            )
            run_id = conn.execute(
                """
                INSERT INTO vendor_coverage_pipeline_runs(scope,vendor_name,status,stages_json,error)
                VALUES ('vendor','Managed Vendor','failed',?,'Parser failed')
                """,
                (json.dumps(stages),),
            ).lastrowid
            with self.assertRaisesRegex(ValueError, "no longer belongs to this vendor"):
                retry_pipeline_stage(run_id, "parse")
        conn.close()

    def test_file_out_includes_stored_freshdesk_conversation(self):
        uploads = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        source = uploads / "vendor-coverage" / "10122" / "conversation.json"
        source.parent.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, uploads, True)
        complete_body = "Inventory update:\n" + ("SKU-123 remains available. " * 1_000)
        source.write_text(json.dumps({
            "source_kind": "freshdesk_conversation",
            "subject": "Inventory update",
            "messages": [{
                "id": "message-1", "direction": "incoming", "trusted_sender": True,
                "sender": "stock@example.com", "created_at": "2026-10-12T10:00:00Z",
                "body_text": complete_body,
            }],
        }), encoding="utf-8")

        with patch("services.viktor.vendor_coverage.settings.UPLOADS_DIR", str(uploads)):
            result = _file_out({
                "id": 1,
                "stored_path": "vendor-coverage/10122/conversation.json",
                "parser_metadata_json": json.dumps({"source_kind": "conversation"}),
            })

        self.assertEqual(result["conversation"]["subject"], "Inventory update")
        self.assertGreater(len(complete_body), 20_000)
        self.assertEqual(result["conversation"]["messages"][0]["body_text"], complete_body.strip())
        self.assertNotIn("stored_path", result)

    def test_vendor_detail_returns_only_the_latest_pipeline_for_that_vendor(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        stages = json.dumps([
            {"id": "freshdesk", "status": "success"},
            {"id": "parse", "status": "failed"},
            {"id": "shopify", "status": "skipped"},
        ])
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"), patch(
            "services.viktor.vendor_coverage._vendor_email_directory",
            return_value={"emails": {"managed vendor": {"stock@example.com"}}, "domains": {}},
        ):
            ensure_vendor_coverage_schema()
            conn.execute(
                "INSERT INTO vendor_coverage_pipeline_runs(scope,vendor_name,status,stages_json) VALUES ('vendor','Managed Vendor','success',?)",
                (stages,),
            )
            expected_id = conn.execute(
                "INSERT INTO vendor_coverage_pipeline_runs(scope,vendor_name,status,stages_json) VALUES ('vendor','Managed Vendor','failed',?)",
                (stages,),
            ).lastrowid
            conn.execute(
                "INSERT INTO vendor_coverage_pipeline_runs(scope,vendor_name,status,stages_json) VALUES ('vendor','Other Vendor','success',?)",
                (stages,),
            )
            detail = get_vendor_detail("Managed Vendor")

        self.assertEqual(detail["pipeline"]["id"], expected_id)
        self.assertEqual(detail["pipeline"]["vendor_name"], "Managed Vendor")
        self.assertEqual(detail["pipeline"]["status"], "failed")
        conn.close()

    def test_freshdesk_locator_seeds_latest_attachment_from_local_ticket_cache(self):
        class FakeFreshdesk:
            @staticmethod
            def _paginate(_path, _params):
                yield {"id": 1, "updated_at": "2026-10-01T00:00:00Z"}
                raise AssertionError("older Freshdesk pages should not be requested")

        ticket = {"id": 10, "to_emails": ["sales@example.com"]}
        attachment = {
            "id": 7, "name": "inventory.csv", "__sender_email": "stock@managedvendor.com",
            "__recipient_emails": ["sales@example.com"], "__received_at": "2026-10-08T10:00:00Z",
        }
        with patch(
            "services.viktor.vendor_coverage._freshdesk_ticket_attachments",
            return_value=(ticket, [attachment]),
        ) as fetch:
            located = _locate_latest_freshdesk_attachment(
                FakeFreshdesk(), sender_emails=["stock@managedvendor.com"],
                allowed_inboxes={"sales@example.com"}, email_configs={}, newer_than=None,
                local_ticket_summaries=[{"id": 10, "updated_at": "2026-10-08T10:00:00Z"}],
            )
        self.assertEqual((located[0]["id"], located[1]["id"]), (10, 7))
        fetch.assert_called_once()

    def test_vendor_coverage_question_routes_to_read_tool(self):
        planned = assistant_tool_registry.resolve_tools_for_query(
            "Which vendor coverage attachments still have parser errors?"
        )
        self.assertIn(
            dashboard_mcp_tools.TOOL_NAME_VENDOR_COVERAGE_DATA,
            [name for name, _args in planned],
        )

    def test_invoice_rows_require_review_instead_of_becoming_listing_changes(self):
        source = {"subject": "Ocean shipment", "original_name": "09.12.2026_1CTNS_COUTURE_IMPORTS_MATSON_OCEAN_INVOICE.xlsx"}
        headers = ["DESCRIPTION", "UNIT PRICE", "STYLE NO.", "QTY/PCS"]
        row = {"DESCRIPTION": "WOVEN DRESS", "UNIT PRICE": "$4.86", "STYLE NO.": "1732", "QTY/PCS": "28"}
        self.assertEqual(_classify_file_row(source, row, headers), ["unknown"])

    def test_mixed_file_classification(self):
        headers = ["SKU", "Quantity", "Action"]
        self.assertEqual(
            classify_row({"SKU": "A", "Quantity": "2", "Action": "new color"}, headers),
            ["new_color", "inventory_update"],
        )

    def test_sydney_inventory_headers_are_recognized(self):
        headers = ["style", "color", "size", "currentqty", "variationSKU"]
        row = dict(zip(headers, ["SC100", "Black", "10", "2", "SC100-BLK-10"]))
        self.assertEqual(classify_row(row, headers), ["inventory_update"])

    def test_partial_shopify_rollup_is_not_verified_live(self):
        self.assertEqual(_rollup_verification_status(["verified"] * 55 + ["mismatch"] * 3), "partial")
        self.assertEqual(_rollup_verification_status(["verified"] * 58), "verified_live")
        self.assertEqual(_rollup_verification_status(["missing"]), "mismatch")

    def test_new_style_requires_vendor_publication_and_one_product(self):
        change = {
            "field_name": "product", "change_type": "new_style", "expected_value": "{}",
            "vendor_names": ["Managed Vendor"], "inventory_location_id": None,
        }
        node = {
            "id": "gid://shopify/ProductVariant/1", "sku": "SKU-1", "price": "10.00",
            "selectedOptions": [], "__matching_product_ids": ["gid://shopify/Product/1"],
            "inventoryItem": {"id": "gid://shopify/InventoryItem/1", "inventoryLevels": {"nodes": []}},
            "product": {
                "id": "gid://shopify/Product/1", "title": "Style 1", "vendor": "Managed Vendor",
                "status": "ACTIVE", "descriptionHtml": "Description", "media": {"nodes": [{"id": "1"}]},
                "resourcePublications": {"nodes": [{"isPublished": True}]},
            },
        }
        self.assertEqual(_compare_change(change, node, None)[0], "verified")
        duplicate = {**node, "__matching_product_ids": ["gid://shopify/Product/1", "gid://shopify/Product/2"]}
        self.assertEqual(_compare_change(change, duplicate, None)[0], "ambiguous")
        missing, observed, error = _compare_change(change, None, None)
        self.assertEqual((missing, observed), ("missing", {"found": False}))
        self.assertIn("not found", error or "")

    def test_missing_vendor_schedule_is_unknown_not_overdue(self):
        self.assertEqual(_freshness(None, None), "unknown")

    def test_vendor_email_directory_uses_only_approved_sheet_rows(self):
        values = [
            [
                "Normalized Vendor", "Approved Sender Domains", "Known Sender Addresses",
                "TDO Shopify Vendor Aliases", "Style / SKU Convention", "Default Assignee",
                "Mapping Status", "Mapping Evidence", "Last Updated (PT)",
            ],
            [
                "Directory Label", "vendor.example", "orders@vendor.example (verified sender)",
                "Managed Vendor; Second Vendor", "", "", "Approved", "", "",
            ],
            [
                "Managed Vendor", "ignored.example", "unapproved@ignored.example",
                "", "", "", "Pending", "", "",
            ],
        ]
        patches = (
            patch(
                "services.viktor.vendor_coverage._vendor_reference",
                return_value={"rows": _tracker("Managed Vendor", "Second Vendor")["rows"]},
            ),
            patch("services.sheets.get_sheet_title_by_gid", return_value="Vendor Directory"),
            patch("services.sheets.read_sheet", return_value=values),
            patch("services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_EMAILS_SHEET_ID", "sheet-id"),
            patch("services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_EMAILS_SHEET_GID", 123),
            patch("services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_EMAILS_SHEET_TAB", "Vendor Directory"),
            patch("services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_EMAILS_CACHE_TTL", 300),
        )
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], patches[6]:
            directory = _vendor_email_directory(force_refresh=True)
        self.assertEqual(directory["emails"]["managed vendor"], {"orders@vendor.example"})
        self.assertEqual(directory["emails"]["second vendor"], {"orders@vendor.example"})
        self.assertEqual(directory["domains"]["managed vendor"], {"vendor.example"})
        self.assertEqual(
            directory["identities"]["managed vendor"],
            {"Managed Vendor"},
        )
        self.assertEqual(directory["status"]["approved_rows"], 1)

    def test_schema_removes_legacy_vendor_email_data(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
            conn.execute(
                "INSERT INTO vendor_settings(canonical_name,sender_emails_json,sender_domains_json) VALUES (?,?,?)",
                ("Managed Vendor", '["old@example.com"]', '["example.com"]'),
            )
            conn.execute("CREATE TABLE vendor_sender_candidates(id INTEGER PRIMARY KEY,email TEXT)")
            conn.execute("INSERT INTO vendor_sender_candidates(email) VALUES ('old@example.com')")
            _reset_vendor_coverage_schema_guard()
            ensure_vendor_coverage_schema()

        row = conn.execute(
            "SELECT sender_emails_json,sender_domains_json FROM vendor_settings WHERE canonical_name='Managed Vendor'"
        ).fetchone()
        self.assertEqual(tuple(row), ("[]", "[]"))
        self.assertIsNone(conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='vendor_sender_candidates'"
        ).fetchone())
        conn.close()

    def test_overdue_vendor_is_not_confirmed_missing_without_explicit_evidence(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            CREATE TABLE store_credentials (id INTEGER PRIMARY KEY);
            CREATE TABLE freshdesk_tickets (id INTEGER PRIMARY KEY,support_email TEXT,recipient_emails_json TEXT,synced_at TEXT);
            INSERT INTO vendor_settings(canonical_name,expected_frequency_days) VALUES ('Managed Vendor',1);
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage.refresh_batch_states"), patch(
            "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ()
        ):
            overview = get_overview()
        self.assertEqual(overview["summary"]["vendors"], 1)
        self.assertEqual(overview["vendors"][0]["freshness"], "overdue")
        self.assertEqual(overview["summary"]["confirmed_missing_files"], 0)
        self.assertEqual(overview["vendors"][0]["confirmed_missing_files"], 0)
        self.assertEqual(overview["vendors"][0]["active_products"], 4)
        self.assertEqual(overview["sources"]["freshdesk"]["reason"], "vendor_coverage_inboxes_not_configured")
        self.assertIsNone(overview["sources"]["freshdesk"]["last_synced_at"])
        conn.execute(
            """
            INSERT INTO vendor_coverage_events(vendor_name,event_type,message,actor_name,created_at)
            VALUES ('Managed Vendor','source_lookup','verification_failed','Viktor','2026-10-08 10:00:00')
            """
        )
        conn.execute(
            "INSERT INTO vendor_coverage_ticket_scans(ticket_id,ticket_updated_at,error) VALUES (1,'2026-10-08','download failed')"
        )
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage.refresh_batch_states"), patch(
            "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",)
        ), patch("services.viktor.vendor_coverage.settings.FRESHDESK_DOMAIN", "fresh.example"), patch(
            "services.viktor.vendor_coverage.settings.FRESHDESK_API_KEY", "key"
        ), patch(
            "services.viktor.vendor_coverage.settings.VIKTOR_API_KEY", "key"
        ):
            source_issue = get_overview()
        self.assertEqual(source_issue["sources"]["freshdesk"]["status"], "issues")
        self.assertEqual(source_issue["sources"]["freshdesk"]["failed"], 1)
        self.assertEqual(source_issue["sources"]["freshdesk"]["last_synced_at"], "2026-10-08 10:00:00")
        conn.executescript("""
            INSERT INTO vendor_source_files(
                source_key,ticket_id,vendor_name,original_name,stored_path,sha256,parse_status,received_at
            ) VALUES ('freshdesk:1:1:hash',1,'Managed Vendor','inventory.csv','vendor-coverage/1/inventory.csv',printf('%064d',1),'parsed','2026-01-01');
            INSERT INTO vendor_work_batches(
                batch_key,source_file_id,vendor_name,status,viktor_status,verification_status,received_complete,excluded
            ) VALUES ('file:1:inventory',1,'Managed Vendor','viktor_completed','completed','not_checked',1,0);
            INSERT INTO vendor_source_files(
                source_key,vendor_name,original_name,parse_status,received_at
            ) VALUES ('freshdesk:2:2:download','Managed Vendor','legacy.csv','error','2025-12-01');
            INSERT INTO vendor_work_batches(
                batch_key,source_file_id,vendor_name,status,viktor_status,verification_status,received_complete,excluded
            ) VALUES ('file:2:legacy',2,'Managed Vendor','needs_review','not_started','not_checked',0,0);
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage.refresh_batch_states"), patch(
            "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",)
        ), patch(
            "services.viktor.vendor_coverage.settings.FRESHDESK_DOMAIN", "fresh.example"
        ):
            execution_only = get_overview()
        self.assertFalse(execution_only["vendors"][0]["received_work_complete"])
        self.assertEqual((execution_only["summary"]["files"], execution_only["summary"]["batches"]), (1, 1))
        self.assertEqual(execution_only["vendors"][0]["latest_file_id"], 1)
        self.assertEqual(
            execution_only["vendors"][0]["latest_download_url"],
            "/api/viktor/vendor-coverage/files/1/download",
        )
        self.assertEqual(execution_only["vendors"][0]["latest_ticket_url"], "https://fresh.example/a/tickets/1")
        conn.execute("UPDATE vendor_work_batches SET status='verified_live',verification_status='verified_live' WHERE id=1")
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage.refresh_batch_states"), patch(
            "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",)
        ):
            verified = get_overview()
        self.assertTrue(verified["vendors"][0]["received_work_complete"])
        conn.execute("UPDATE vendor_source_files SET parse_status='error',parse_error='bad headers'")
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.ensure_vendor_coverage_schema"
        ), patch("services.viktor.vendor_coverage.refresh_batch_states"), patch(
            "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",)
        ):
            parse_error = get_overview()
        self.assertEqual(parse_error["vendors"][0]["status"], "needs_review")
        self.assertFalse(parse_error["vendors"][0]["received_work_complete"])
        self.assertEqual(parse_error["vendors"][0]["next_action"], "Review current file parse error")
        conn.close()

    def test_sale_item_is_ninety_percent_of_cost(self):
        self.assertEqual(sale_item_price("90"), Decimal("81.00"))

    def test_changed_expected_value_invalidates_old_execution_and_verification(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("""
            CREATE TABLE vendor_expected_changes (
                id INTEGER PRIMARY KEY, change_key TEXT UNIQUE, batch_id INTEGER,
                queue_item_id INTEGER, source_row TEXT, sku TEXT, style TEXT, color TEXT, size TEXT,
                change_type TEXT, field_name TEXT, current_value TEXT, expected_value TEXT,
                inventory_mode TEXT, shopify_store TEXT, shopify_product_id TEXT,
                shopify_variant_id TEXT, inventory_location_id TEXT, issue_code TEXT, issue_text TEXT,
                approval_status TEXT DEFAULT 'pending', execution_status TEXT DEFAULT 'not_started',
                viktor_activity_id INTEGER, baseline_status TEXT DEFAULT 'not_checked',
                baseline_observed_value TEXT, baseline_error TEXT, baseline_checked_at TEXT,
                verification_status TEXT DEFAULT 'not_checked', observed_value TEXT,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        values = {
            "change_key": "row:1", "batch_id": 1, "queue_item_id": 1, "source_row": "2",
            "sku": "SKU-1", "style": "S1", "color": "Red", "size": "M",
            "change_type": "inventory_update", "field_name": "inventory_quantity",
            "current_value": "1", "expected_value": "2", "inventory_mode": "snapshot",
            "shopify_store": "tdo", "shopify_product_id": None, "shopify_variant_id": None,
            "inventory_location_id": None, "issue_code": None, "issue_text": None,
        }
        with patch("services.viktor.vendor_coverage.get_db", fake_db):
            _upsert_change(**values)
            conn.execute("UPDATE vendor_expected_changes SET approval_status='approved',execution_status='completed',viktor_activity_id=7,verification_status='verified',observed_value='2'")
            _upsert_change(**{**values, "expected_value": "3"})
        row = conn.execute("SELECT * FROM vendor_expected_changes").fetchone()
        self.assertEqual((row["approval_status"], row["execution_status"], row["viktor_activity_id"], row["verification_status"]), ("pending", "not_started", None, "not_checked"))
        conn.close()

    def test_viktor_json_is_committed_only_after_shopify_verification(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            try:
                yield conn
            except Exception:
                if write:
                    conn.rollback()
                raise
            else:
                if write:
                    conn.commit()

        if True:
            uploads = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
            self.addCleanup(shutil.rmtree, uploads, True)
            stored_path = "vendor-coverage/test/inventory.csv"
            source_file = uploads / stored_path
            source_file.parent.mkdir(parents=True)
            source_file.write_text("SKU,Quantity\nSKU-1,2\n", encoding="utf-8")
            digest = hashlib.sha256(source_file.read_bytes()).hexdigest()
            source = {
                "file_id": 1, "vendor": "Managed Vendor", "ticket_id": None,
                "attachment_id": None, "filename": "inventory.csv", "sha256": digest,
                "received_at": None,
            }
            normalized = {
                "schema_version": 1, "status": "parsed", "source": source,
                "mapping": {"method": "viktor", "confidence": 1.0, "warnings": []},
                "shopify_settings": {
                    "store": "tdo", "inventory_mode": "snapshot",
                    "inventory_location_id": None, "vendor_names": ["Managed Vendor"],
                },
                "summary": {
                    "records": 2, "changes": 2, "blocked_records": 0,
                    "work_types": ["inventory_update"],
                },
                "records": [{
                    "source_row": "2", "sku": "", "style": "STYLE-1", "color": "Red", "size": "S",
                    "quantity": "2", "action": "", "work_type": "inventory_update",
                    "reason": "Imported inventory_update", "ready_for_shopify": True,
                    "fields": [{
                        "field_name": "inventory_quantity", "expected_value": "2",
                        "issue_code": None, "issue_text": None,
                    }],
                }, {
                    "source_row": "2", "sku": "", "style": "STYLE-1", "color": "Red", "size": "M",
                    "quantity": "3", "action": "", "work_type": "inventory_update",
                    "reason": "Imported inventory_update", "ready_for_shopify": True,
                    "fields": [{
                        "field_name": "inventory_quantity", "expected_value": "3",
                        "issue_code": None, "issue_text": None,
                    }],
                }],
            }

            with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
                "services.viktor.vendor_coverage.settings.UPLOADS_DIR", str(uploads),
            ):
                ensure_vendor_coverage_schema()
                conn.execute("""
                    CREATE TABLE viktor_listing_queue_items (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,source_key TEXT UNIQUE,batch_id TEXT,queue_id TEXT,
                        source_file TEXT,source_row TEXT,vendor TEXT,sku TEXT,style TEXT,color TEXT,size TEXT,
                        source_quantity TEXT,validation_status TEXT,tdo_match_status TEXT,tdo_product_variant_id TEXT,
                        current_quantity TEXT,proposed_quantity TEXT,reason_evidence TEXT,approval_status TEXT,
                        applied_evidence TEXT,raw_json TEXT,active INTEGER,first_seen_at TEXT,updated_at TEXT,last_seen_at TEXT
                    )
                """)
                conn.execute("INSERT INTO vendor_settings(canonical_name,inventory_mode) VALUES ('Managed Vendor','snapshot')")
                conn.execute("""
                    INSERT INTO vendor_source_files(
                        id,source_key,vendor_name,original_name,stored_path,sha256,revision,parse_status,parser_metadata_json
                    ) VALUES (1,'source-1','Managed Vendor','inventory.csv',?,?,1,'staging',?)
                """, (stored_path, digest, json.dumps({"viktor_workspace_path": "/work/vendor/source.csv"})))
                conn.commit()

                with patch(
                    "services.viktor.vendor_coverage_stages.normalize_attachment",
                    return_value=normalized,
                ):
                    parsed = _parse_file(1)
                self.assertEqual(parsed["rows"], 2)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_work_batches").fetchone()[0], 0)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_expected_changes").fetchone()[0], 0)

                with patch(
                    "services.viktor.vendor_coverage_stages.verify_shopify",
                    side_effect=RuntimeError("Shopify temporarily unavailable (503)"),
                ):
                    with self.assertRaisesRegex(RuntimeError, "temporarily unavailable"):
                        _verify_staged_file(1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_expected_changes").fetchone()[0], 0)

                verified = json.loads(json.dumps(normalized))
                verified["status"] = "verified"
                verified["verification"] = {
                    "checked": 2, "verified": 2, "mismatch": 0, "missing": 0,
                    "ambiguous": 0, "stale": 0, "blocked": 0, "errors": [],
                }
                verified["records"][0]["fields"][0]["verification"] = {
                    "result": "verified",
                    "observed": {
                        "found": True, "inventory_quantity": 2, "product_id": "1",
                        "variant_id": "2", "inventory_item_id": "3",
                    },
                    "error": None, "current_value": "2",
                }
                verified["records"][1]["fields"][0]["verification"] = {
                    "result": "verified",
                    "observed": {
                        "found": True, "inventory_quantity": 3, "product_id": "1",
                        "variant_id": "4", "inventory_item_id": "5",
                    },
                    "error": None, "current_value": "3",
                }
                def verify_chunk(config, **_kwargs):
                    start, end = config["record_start"], config["record_end"]
                    chunk = json.loads(json.dumps(verified))
                    chunk["records"] = chunk["records"][start:end]
                    chunk["verification"] = {
                        "checked": end - start, "verified": end - start,
                        "mismatch": 0, "missing": 0, "ambiguous": 0,
                        "stale": 0, "blocked": 0, "errors": [],
                    }
                    return chunk

                progress = []
                with patch(
                    "services.viktor.vendor_coverage_stages.verify_shopify",
                    side_effect=verify_chunk,
                ) as verify:
                    result = _verify_staged_file(1, chunk_size=1, progress=progress.append)
                self.assertEqual(result["status"], "verified")
                self.assertEqual(verify.call_count, 2)
                self.assertEqual([item["records_checked"] for item in progress], [1, 2])
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_expected_changes").fetchone()[0], 0)

                committed = _commit_verified_file(1)
                self.assertEqual(committed["changes"], 2)
                self.assertEqual(conn.execute("SELECT parse_status FROM vendor_source_files WHERE id=1").fetchone()[0], "parsed")
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_work_batches").fetchone()[0], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_expected_changes").fetchone()[0], 2)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM viktor_listing_queue_items WHERE active=1").fetchone()[0], 2)
                self.assertEqual(_commit_verified_file(1)["changes"], 2)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_expected_changes").fetchone()[0], 2)
        conn.close()

    def test_same_ticket_attachments_do_not_supersede_each_other(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_source_files(
                id,source_key,source_type,ticket_id,attachment_id,vendor_name,original_name,
                stored_path,sha256,parse_status
            ) VALUES
                (1,'old','freshdesk',9,'1','Managed Vendor','old.csv','vendor-coverage/9/old.csv',printf('%064d',1),'parsed'),
                (2,'first','freshdesk',10,'2','Managed Vendor','first.csv','vendor-coverage/10/first.csv',printf('%064d',2),'parsed'),
                (3,'second','freshdesk',10,'3','Managed Vendor','second.csv','vendor-coverage/10/second.csv',printf('%064d',3),'parsed');
            INSERT INTO vendor_work_batches(id,batch_key,source_file_id,vendor_name,excluded)
            VALUES (1,'old-batch',1,'Managed Vendor',0),(2,'first-batch',2,'Managed Vendor',0);
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db):
            result = _activate_source_file(3)
        self.assertEqual(result["files"], 1)
        self.assertEqual(
            [tuple(row) for row in conn.execute("SELECT id,parse_status FROM vendor_source_files ORDER BY id")],
            [(1, "superseded"), (2, "parsed"), (3, "parsed")],
        )
        self.assertEqual(
            [row[0] for row in conn.execute("SELECT excluded FROM vendor_work_batches ORDER BY id")],
            [1, 0],
        )
        conn.close()

    def test_failed_candidate_cannot_replace_active_vendor_source(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_settings(canonical_name) VALUES ('Managed Vendor');
            INSERT INTO vendor_source_files(
                id,source_key,ticket_id,attachment_id,vendor_name,original_name,stored_path,sha256,parse_status
            ) VALUES
                (1,'old',1,'1','Managed Vendor','old.csv','vendor-coverage/1/old.csv',printf('%064d',1),'parsed'),
                (2,'candidate',2,'2','Managed Vendor','candidate.csv','vendor-coverage/2/candidate.csv',printf('%064d',2),'error');
            INSERT INTO vendor_work_batches(id,batch_key,source_file_id,vendor_name,excluded)
            VALUES (1,'old-batch',1,'Managed Vendor',0);
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db):
            with self.assertRaisesRegex(ValueError, "successfully processed"):
                _activate_source_file(2)
        self.assertEqual(
            [tuple(row) for row in conn.execute("SELECT id,parse_status FROM vendor_source_files ORDER BY id")],
            [(1, "parsed"), (2, "error")],
        )
        self.assertEqual(conn.execute("SELECT excluded FROM vendor_work_batches WHERE id=1").fetchone()[0], 0)
        conn.close()

    def test_source_lookup_batch_prioritizes_missing_data_without_starving_existing(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_settings(canonical_name) VALUES
                ('Missing First'),('Missing Second'),('Existing First'),('Existing Second');
            INSERT INTO vendor_source_files(source_key,vendor_name,original_name,stored_path,parse_status) VALUES
                ('existing-1','Existing First','one.csv','vendor-coverage/one.csv','parsed'),
                ('existing-2','Existing Second','two.csv','vendor-coverage/two.csv','stored_review');
            INSERT INTO vendor_coverage_events(vendor_name,event_type,message,created_at) VALUES
                ('Missing First','source_lookup','not found','2026-01-01'),
                ('Missing Second','source_lookup','not found','2026-02-01'),
                ('Existing First','source_lookup','found','2026-01-01'),
                ('Existing Second','source_lookup','found','2026-02-01');
        """)
        approved = {
            "missing first": {"m1@example.com"}, "missing second": {"m2@example.com"},
            "existing first": {"e1@example.com"}, "existing second": {"e2@example.com"},
        }
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage._approved_vendor_emails", return_value=approved,
        ), patch(
            "services.viktor.vendor_coverage._vendor_reference",
            return_value={"rows": _tracker("Missing First", "Missing Second", "Existing First", "Existing Second")["rows"]},
        ):
            first_batch = _source_lookup_rows(2, email_state="present")
            full_batch = _source_lookup_rows(4, email_state="present")
        self.assertEqual([row["canonical_name"] for row in first_batch], ["Missing First", "Existing First"])
        self.assertEqual(
            [row["canonical_name"] for row in full_batch],
            ["Missing First", "Missing Second", "Existing First", "Existing Second"],
        )
        conn.close()

    def test_revised_file_carries_only_unchanged_verified_changes(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch.object(Path, "mkdir"):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_source_files(id,source_key,ticket_id,attachment_id,vendor_name,original_name,revision)
            VALUES (1,'old',10,'a','Managed Vendor','old.csv',1),(2,'new',10,'a','Managed Vendor','new.csv',2);
            INSERT INTO vendor_work_batches(id,batch_key,source_file_id,vendor_name,work_type)
            VALUES (1,'old:inventory',1,'Managed Vendor','inventory_update'),
                   (2,'new:inventory',2,'Managed Vendor','inventory_update');
            INSERT INTO vendor_expected_changes(
                id,change_key,batch_id,sku,change_type,field_name,expected_value,inventory_mode,shopify_store,
                approval_status,execution_status,baseline_status,verification_status,observed_value
            ) VALUES
                (1,'old:unchanged',1,'SKU-1','inventory_update','inventory_quantity','5','snapshot','tdo',
                 'approved','completed','mismatch','verified','{"inventory_quantity":5}'),
                (2,'old:changed',1,'SKU-2','inventory_update','inventory_quantity','4','snapshot','tdo',
                 'approved','completed','mismatch','verified','{"inventory_quantity":4}'),
                (3,'new:unchanged',2,'SKU-1','inventory_update','inventory_quantity','5','snapshot','tdo',
                 'pending','not_started','not_checked','not_checked',NULL),
                (4,'new:changed',2,'SKU-2','inventory_update','inventory_quantity','6','snapshot','tdo',
                 'pending','not_started','not_checked','not_checked',NULL);
            INSERT INTO vendor_verifications(
                batch_id,expected_change_id,shopify_store,phase,result,expected_json,observed_json,checked_at
            ) VALUES
                (1,1,'tdo','final','verified','{}','{"inventory_quantity":5}','2026-10-01 00:00:00'),
                (1,2,'tdo','final','verified','{}','{"inventory_quantity":4}','2026-10-01 00:00:00');
        """)
        with patch("services.viktor.vendor_coverage.get_db", fake_db):
            carried = _carry_forward_unchanged_verified_changes(2, 1)
        rows = conn.execute(
            "SELECT id,approval_status,execution_status,verification_status FROM vendor_expected_changes WHERE id IN (3,4) ORDER BY id"
        ).fetchall()
        self.assertEqual(carried, 1)
        self.assertEqual(tuple(rows[0][1:]), ("approved", "completed", "verified"))
        self.assertEqual(tuple(rows[1][1:]), ("pending", "not_started", "not_checked"))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_verifications WHERE expected_change_id=3").fetchone()[0], 1)
        conn.close()

    def test_expired_freshdesk_url_is_refreshed_once(self):
        response = requests.Response()
        response.status_code = 403
        expired = requests.HTTPError(response=response)

        class Freshdesk:
            @staticmethod
            def _get(path, _params=None):
                if path.endswith("/conversations"):
                    return []
                return {"attachments": [{"id": 7, "name": "stock.csv", "attachment_url": "https://fresh.example/new"}]}

        with patch("services.viktor.vendor_coverage._download_attachment", side_effect=[expired, b"fresh"]):
            payload, url = _download_freshdesk_attachment(Freshdesk, 10, "7", "stock.csv", "https://fresh.example/old")
        self.assertEqual(payload, b"fresh")
        self.assertEqual(url, "https://fresh.example/new")

    def test_sync_runs_vendor_reference_freshdesk_and_shopify_without_listing_queue_intake(self):
        with patch("services.viktor.vendor_coverage.ensure_vendor_coverage_schema"), patch(
            "services.viktor.vendor_coverage.sync_vendor_reference", return_value={"managed_vendors": 2}
        ), patch(
            "services.viktor.vendor_coverage.create_pipeline_run", return_value={"id": 7},
        ), patch(
            "services.viktor.vendor_coverage.run_pipeline", return_value={"id": 7, "status": "success"},
        ) as run:
            result = sync_vendor_coverage()
        self.assertEqual(result["vendor_tracker"], {"managed_vendors": 2})
        self.assertEqual(result["pipeline"], {"id": 7, "status": "success"})
        run.assert_called_once_with(7)

    def test_vendor_reference_refresh_is_not_persisted(self):
        tracker = {
            "rows": [{
                "sheet_row": 2, "vendor": "Managed Vendor", "active_products": 4,
                "available_inventory": 9, "last_new_listing_added": "2026-10-01",
                "days_since_new_listing": 7, "last_large_inventory_movement": "2026-10-02",
                "days_since_movement": 6, "inventory_change": "+2", "last_listing_updated": "2026-10-03",
                "days_since_listing_update": 5, "notes": "reference",
            }],
            "source": {"tab": "Sheet1", "gid": 0},
        }
        with patch("services.viktor.vendor_coverage.get_db") as database, patch(
            "services.operations.vendor_tracker_service.get_vendor_coverage_tracker", return_value=tracker,
        ):
            result = sync_vendor_reference()
        self.assertEqual(result["managed_vendors"], 1)
        self.assertEqual(result["source"], {"tab": "Sheet1", "gid": 0})
        database.assert_not_called()

    def test_empty_vendor_reference_is_rejected_without_database_fallback(self):
        tracker = {"rows": [], "source": {"tab": "Sheet1", "gid": 0}}
        with patch("services.viktor.vendor_coverage.get_db") as database, patch(
            "services.operations.vendor_tracker_service.get_vendor_coverage_tracker", return_value=tracker,
        ):
            with self.assertRaisesRegex(RuntimeError, "returned no rows"):
                sync_vendor_reference()
        database.assert_not_called()

    def test_vendor_reference_collapses_spacing_duplicates(self):
        tracker = _tracker("Portia & Scarlett", "Portia\u00a0&\u00a0Scarlett")
        with patch(
            "services.operations.vendor_tracker_service.get_vendor_coverage_tracker", return_value=tracker,
        ):
            reference = vendor_coverage_service._vendor_reference(force_refresh=True)
        self.assertEqual([row["vendor"] for row in reference["rows"]], ["Portia & Scarlett"])

    def test_inventory_mode_setting_unblocks_only_inventory_mode_issues(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.executescript("""
            CREATE TABLE vendor_settings (
                id INTEGER PRIMARY KEY,canonical_name TEXT UNIQUE,aliases_json TEXT,
                expected_frequency_days INTEGER,inventory_mode TEXT,shopify_store TEXT,
                inventory_location_id TEXT,version INTEGER,updated_at TEXT
            );
            CREATE TABLE vendor_source_files (
                id INTEGER PRIMARY KEY,source_type TEXT,vendor_name TEXT,sender_email TEXT,subject TEXT,original_name TEXT
            );
            CREATE TABLE vendor_work_batches (
                id INTEGER PRIMARY KEY,vendor_name TEXT,source_file_id INTEGER,updated_at TEXT
            );
            CREATE TABLE viktor_listing_queue_items (
                id INTEGER PRIMARY KEY,vendor TEXT,validation_status TEXT,updated_at TEXT
            );
            CREATE TABLE vendor_expected_changes (
                id INTEGER PRIMARY KEY,batch_id INTEGER,queue_item_id INTEGER,change_type TEXT,inventory_mode TEXT,
                shopify_store TEXT,inventory_location_id TEXT,issue_code TEXT,issue_text TEXT,updated_at TEXT
            );
            INSERT INTO vendor_settings VALUES (
                1,'Managed Vendor','[]',NULL,'unknown','tdo',NULL,1,NULL
            );
            INSERT INTO vendor_work_batches VALUES (10,'Managed Vendor',NULL,NULL);
            INSERT INTO viktor_listing_queue_items VALUES (20,'Managed Vendor','Needs review',NULL);
            INSERT INTO vendor_expected_changes VALUES
                (30,10,20,'inventory_update','unknown','tdo',NULL,'inventory_mode_unknown','Choose mode',NULL),
                (31,10,20,'inventory_update','unknown','tdo',NULL,'blank_quantity','Blank quantity',NULL);
        """)

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        values = {
            "aliases": [],
            "inventory_mode": "snapshot", "shopify_store": "tdo", "inventory_location_id": None,
        }
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage._event"
        ), patch("services.viktor.vendor_coverage.refresh_batch_states"), patch(
            "services.viktor.vendor_coverage.get_vendor_detail", return_value={"settings": {"inventory_mode": "snapshot"}}
        ):
            result = update_vendor_settings("Managed Vendor", 1, values, {"id": 1})
        rows = conn.execute(
            "SELECT inventory_mode,issue_code FROM vendor_expected_changes ORDER BY id"
        ).fetchall()
        self.assertEqual(result["inventory_mode"], "snapshot")
        self.assertEqual([tuple(row) for row in rows], [("snapshot", None), ("snapshot", "blank_quantity")])
        self.assertEqual(
            conn.execute("SELECT validation_status FROM viktor_listing_queue_items WHERE id=20").fetchone()[0],
            "Needs review",
        )
        conn.close()

    def test_viktor_freshdesk_stage_downloads_and_reuses_attachment(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db):
            ensure_vendor_coverage_schema()
        conn.executescript("""
            INSERT INTO vendor_settings(canonical_name) VALUES ('Managed Vendor');
        """)
        payload = b"SKU,Quantity\nA,2\n"
        manifest = {
            "status": "success", "vendor": "Managed Vendor", "ticket_id": 10,
            "attachment_id": 7, "subject": "Inventory", "filename": "inventory.csv",
            "sender_email": "stock@managedvendor.com", "received_at": "2026-10-08T10:00:00Z",
            "content_type": "text/csv", "workspace_path": "/work/vendor-coverage/test/source.csv",
        }
        progress_states = []
        if True:
            root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
            root.mkdir(parents=True)
            self.addCleanup(shutil.rmtree, root, True)
            uploads = root / "uploads"
            with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
                "services.viktor.vendor_coverage.settings.VIKTOR_API_KEY", "key",
            ), patch(
                "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",),
            ), patch(
                "services.viktor.vendor_coverage._approved_vendor_emails",
                return_value={"managed vendor": {"stock@managedvendor.com"}},
            ), patch(
                "services.viktor.vendor_coverage.settings.UPLOADS_DIR", str(uploads),
            ), patch(
                "services.viktor.vendor_coverage_stages.freshdesk_attachment",
                return_value=(manifest, payload),
            ) as run_stage:
                result = sync_freshdesk_attachments(limit=1, parse_files=False, progress=progress_states.append)
                repeated = sync_freshdesk_attachments(limit=1, parse_files=False)
                manifest.update(
                    ticket_id=9,
                    attachment_id=6,
                    received_at="2026-10-07T10:00:00Z",
                    workspace_path="/work/vendor-coverage/test/older.csv",
                )
                older_result = sync_freshdesk_attachments(limit=1, parse_files=False)

        self.assertEqual((result["downloaded"], result["duplicates"]), (1, 0))
        self.assertEqual(progress_states[0]["current_vendor"], "Managed Vendor")
        self.assertEqual(progress_states[0]["vendors_checked"], 0)
        self.assertEqual((repeated["downloaded"], repeated["duplicates"]), (1, 1))
        self.assertEqual((older_result["downloaded"], older_result["duplicates"]), (1, 1))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_source_files").fetchone()[0], 1)
        stored = conn.execute(
            "SELECT vendor_name,sender_email,original_name,parser_metadata_json FROM vendor_source_files"
        ).fetchone()
        self.assertEqual(tuple(stored[:3]), ("Managed Vendor", "stock@managedvendor.com", "inventory.csv"))
        self.assertEqual(
            json.loads(stored["parser_metadata_json"])["viktor_workspace_path"],
            "/work/vendor-coverage/test/source.csv",
        )
        self.assertNotIn("last_inventory_update", run_stage.call_args_list[0].args[0])
        self.assertNotIn("ticket_summaries", run_stage.call_args_list[0].args[0])
        conn.close()

    def test_viktor_freshdesk_sync_stores_all_latest_ticket_attachments(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        with patch("services.viktor.vendor_coverage.get_db", fake_db):
            ensure_vendor_coverage_schema()
        conn.execute("INSERT INTO vendor_settings(canonical_name) VALUES ('Managed Vendor')")
        sources = [
            {
                "status": "success", "vendor": "Managed Vendor", "ticket_id": 1817,
                "attachment_id": attachment_id, "subject": "TODAY'S FILES", "filename": filename,
                "sender_email": "stock@example.com", "received_at": "2026-10-12T10:00:00Z",
                "content_type": "text/csv", "workspace_path": f"/work/{filename}",
                "source_kind": "attachment",
            }
            for attachment_id, filename in ((1, "P&S CHN.csv"), (2, "P&S US.csv"))
        ]
        manifest = {**sources[0], "sources": sources}
        uploads = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        self.addCleanup(shutil.rmtree, uploads, True)
        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.settings.VIKTOR_API_KEY", "key",
        ), patch(
            "services.viktor.vendor_coverage.settings.VENDOR_COVERAGE_INBOXES", ("sales@example.com",),
        ), patch(
            "services.viktor.vendor_coverage.settings.UPLOADS_DIR", str(uploads),
        ), patch(
            "services.viktor.vendor_coverage_stages.freshdesk_attachment",
            return_value=(manifest, [(sources[0], b"SKU,Quantity\nA,2\n"), (sources[1], b"SKU,Quantity\nB,3\n")]),
        ):
            result = sync_freshdesk_attachments(limit=1, parse_files=False)

        self.assertEqual((result["downloaded"], result["tickets"], result["attachments"]), (2, 1, 2))
        names = [row[0] for row in conn.execute("SELECT original_name FROM vendor_source_files ORDER BY attachment_id")]
        self.assertEqual(names, ["P_S_CHN.csv", "P_S_US.csv"])
        conn.close()

    def test_viktor_freshdesk_stage_processes_only_newest_usable_ticket(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        calls = []
        tickets = {
            20: {
                "id": 20, "subject": "TODAY'S FILES", "created_at": "2026-09-20T00:00:00Z",
                "updated_at": "2026-09-20T00:00:00Z", "requester": {"email": "stock@example.com"},
                "email_config_id": 1, "support_email": "examplecomsales@example.freshdesk.com",
                "to_emails": ["stock@example.com"],
                "attachments": [
                    {"id": 20, "name": "P&S CHN.csv", "created_at": "2026-09-20T00:00:00Z"},
                    {"id": 22, "name": "P&S US.csv", "created_at": "2026-09-20T00:00:00Z"},
                ],
                "conversations": [{
                    "incoming": True, "from_email": "stock@example.com", "to_emails": ["sales@example.com"],
                    "created_at": "2026-09-23T00:00:00Z",
                    "attachments": [{"id": 21, "name": "inventory-later.csv"}],
                }],
            },
            10: {
                "id": 10, "subject": "Inventory update", "created_at": "2026-09-01T00:00:00Z",
                "updated_at": "2026-09-22T00:00:00Z", "requester": {"email": "stock@example.com"},
                "to_emails": ["sales@example.com"], "attachments": [],
                "conversations": [{
                    "incoming": True, "from_email": "stock@example.com", "to_emails": ["sales@example.com"],
                    "created_at": "2026-09-22T00:00:00Z",
                    "attachments": [{"id": 10, "name": "inventory-latest.csv"}],
                }],
            },
        }

        async def proxy_get(*, url, query_params):
            calls.append((url, dict(query_params)))
            if url == "/api/v2/tickets":
                return [
                    {key: ticket[key] for key in ("id", "subject", "created_at", "updated_at")}
                    for ticket in tickets.values()
                ]
            if url == "/api/v2/email_configs":
                return [{"id": 1, "email": "info@example.com"}]
            return tickets[int(url.rsplit("/", 1)[-1])]

        async def download_attachment(*, ticketId, attachmentId, syncDir):
            path = Path(syncDir) / f"{ticketId}-{attachmentId}.csv"
            path.write_text("SKU,Quantity\nA,2\n", encoding="utf-8")
            return str(path)

        freshdesk = types.ModuleType("pd_freshdesk")
        freshdesk.pd_freshdesk_proxy_get = proxy_get
        freshdesk.pd_freshdesk_download_attachment = download_attachment
        config = {
            "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
            "emails": ["stock@example.com"], "inboxes": ["sales@example.com"],
        }
        with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
            os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
        ), patch("time.sleep"):
            exec(_code(config, FRESHDESK_STAGE), {})

        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        ticket_queries = [params for url, params in calls if url == "/api/v2/tickets"]
        detail_calls = [url for url, _ in calls if url.startswith("/api/v2/tickets/")]
        self.assertEqual(len(ticket_queries), 1)
        self.assertEqual(ticket_queries[0]["order_by"], "created_at")
        self.assertEqual(ticket_queries[0]["per_page"], 50)
        self.assertIn("updated_since", ticket_queries[0])
        self.assertEqual(detail_calls, ["/api/v2/tickets/20"])
        self.assertEqual((manifest["ticket_id"], manifest["attachment_id"]), (20, 20))
        self.assertEqual({source["attachment_id"] for source in manifest["sources"]}, {20, 22})
        self.assertEqual(manifest["received_at"], tickets[20]["created_at"])

    def test_viktor_freshdesk_stage_selects_latest_ticket_across_verified_emails(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        calls = []
        tickets = {
            "first@example.com": {
                "id": 10, "subject": "Inventory update", "created_at": "2026-10-01T00:00:00Z",
                "updated_at": "2026-10-01T00:00:00Z", "requester": {"email": "first@example.com"},
                "to_emails": ["sales@example.com"], "attachments": [{"id": 10, "name": "old.csv"}],
            },
            "second@example.com": {
                "id": 20, "subject": "Inventory update", "created_at": "2026-10-02T00:00:00Z",
                "updated_at": "2026-10-02T00:00:00Z", "requester": {"email": "second@example.com"},
                "to_emails": ["sales@example.com"], "attachments": [{"id": 20, "name": "latest.csv"}],
            },
        }

        async def proxy_get(*, url, query_params):
            calls.append((url, dict(query_params)))
            if url == "/api/v2/email_configs":
                return [{"id": 1, "email": "sales@example.com"}]
            if url == "/api/v2/tickets":
                ticket = tickets[query_params["email"]]
                return [{key: ticket[key] for key in ("id", "subject", "created_at", "updated_at")}]
            return next(ticket for ticket in tickets.values() if str(ticket["id"]) == url.rsplit("/", 1)[-1])

        async def download_attachment(*, ticketId, attachmentId, syncDir):
            path = Path(syncDir) / f"{ticketId}-{attachmentId}.csv"
            path.write_text("SKU,Quantity\nA,2\n", encoding="utf-8")
            return str(path)

        freshdesk = types.ModuleType("pd_freshdesk")
        freshdesk.pd_freshdesk_proxy_get = proxy_get
        freshdesk.pd_freshdesk_download_attachment = download_attachment
        config = {
            "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
            "emails": list(tickets), "inboxes": ["sales@example.com"],
        }
        with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
            os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
        ), patch("time.sleep"):
            exec(_code(config, FRESHDESK_STAGE), {})

        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        ticket_queries = [params for url, params in calls if url == "/api/v2/tickets"]
        detail_calls = [url for url, _ in calls if url.startswith("/api/v2/tickets/")]
        self.assertEqual(len(ticket_queries), 2)
        self.assertTrue(all(params["per_page"] == 50 for params in ticket_queries))
        self.assertEqual(detail_calls, ["/api/v2/tickets/20"])
        self.assertEqual((manifest["ticket_id"], manifest["attachment_id"]), (20, 20))

    def test_viktor_freshdesk_stage_searches_older_tickets_without_weakening_verification(self):
        for rejection in ("irrelevant", "auto_reply", "shared_sender", "sender", "inbox", "limit", "api_error", "empty"):
            with self.subTest(rejection=rejection):
                root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
                output = root / "output"
                output.mkdir(parents=True)
                self.addCleanup(shutil.rmtree, root, True)
                older = {
                    "id": 9, "subject": "Managed Vendor inventory update", "created_at": "2026-09-01T00:00:00Z",
                    "requester": {"email": "stock@example.com"}, "to_emails": ["sales@example.com"],
                    "attachments": [{"id": 9, "name": "inventory.csv"}],
                }
                newer = {
                    **older, "id": 10, "created_at": "2026-10-01T00:00:00Z",
                    "subject": "Thank you", "attachments": [],
                }
                if rejection == "auto_reply":
                    newer.update(subject="Automatic reply: Inventory update", attachments=[{"id": 10, "name": "inventory.csv"}])
                elif rejection in ("shared_sender", "sender", "inbox"):
                    newer.update(subject="Inventory update", attachments=[{"id": 10, "name": "inventory.csv"}])
                    if rejection == "sender":
                        newer["requester"] = {"email": "unapproved@example.com"}
                    elif rejection == "inbox":
                        newer["to_emails"] = ["unapproved-inbox@example.com"]
                calls = []
                downloads = []

                async def proxy_get(*, url, query_params):
                    calls.append((url, dict(query_params)))
                    if url == "/api/v2/email_configs":
                        return [{"id": 1, "email": "sales@example.com"}]
                    if url == "/api/v2/tickets":
                        if rejection == "empty":
                            return []
                        return [{"id": item["id"], "created_at": item["created_at"]} for item in (older, newer)]
                    if rejection == "api_error":
                        return {"error": "Freshdesk unavailable"}
                    return newer if url.endswith("/10") else older

                async def download_attachment(*, ticketId, attachmentId, syncDir):
                    downloads.append((ticketId, attachmentId))
                    path = Path(syncDir) / "inventory.csv"
                    path.write_text("SKU,Quantity\nA,2\n", encoding="utf-8")
                    return str(path)

                freshdesk = types.ModuleType("pd_freshdesk")
                freshdesk.pd_freshdesk_proxy_get = proxy_get
                freshdesk.pd_freshdesk_download_attachment = download_attachment
                config = {
                    "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
                    "emails": ["stock@example.com"], "inboxes": ["sales@example.com"],
                    "shared_emails": ["stock@example.com"] if rejection == "shared_sender" else [],
                    "lookback_days": 120, "ticket_limit": 1 if rejection == "limit" else 10,
                }
                with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
                    os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
                ), patch("time.sleep"):
                    exec(_code(config, FRESHDESK_STAGE), {})
                manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
                query = next(params for url, params in calls if url == "/api/v2/tickets")
                since = datetime.fromisoformat(query["updated_since"].replace("Z", "+00:00"))
                self.assertAlmostEqual((datetime.now(timezone.utc) - since).total_seconds() / 86400, 120, places=3)
                if rejection in ("limit", "api_error", "empty"):
                    self.assertEqual(manifest["status"], "error")
                    self.assertEqual(downloads, [])
                    if rejection == "limit":
                        self.assertTrue(manifest["search_limited"])
                        self.assertEqual(manifest["tickets_checked"], 1)
                        self.assertIn("older matches may exist", manifest["failure_reason"])
                    elif rejection == "api_error":
                        self.assertEqual(manifest["failure_code"], "freshdesk_api_error")
                    else:
                        self.assertIn("last 120 days", manifest["failure_reason"])
                        self.assertNotIn("not a Freshdesk contact", manifest["failure_reason"])
                else:
                    self.assertEqual((manifest["status"], manifest["ticket_id"]), ("success", 9))
                    self.assertEqual(manifest["tickets_checked"], 2)
                    self.assertEqual(downloads, [(9, 9)])

    def test_viktor_freshdesk_stage_accepts_historical_unmapped_inbox(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        ticket = {
            "id": 10, "subject": "Daily inventory report", "created_at": "2025-02-27T16:02:06Z",
            "requester": {"email": "stock@example.com"}, "email_config_id": 99,
            "to_emails": ["buyer@example.com"],
            "attachments": [{"id": 7, "name": "inventory.xls"}],
        }

        async def proxy_get(*, url, query_params):
            if url == "/api/v2/email_configs":
                return [{"id": 1, "to_email": "sales@example.com"}]
            if url == "/api/v2/tickets":
                return [{key: ticket[key] for key in ("id", "subject", "created_at")}]
            return ticket

        async def download_attachment(*, ticketId, attachmentId, syncDir):
            path = Path(syncDir) / f"{ticketId}-{attachmentId}.xls"
            path.write_bytes(b"inventory")
            return str(path)

        freshdesk = types.ModuleType("pd_freshdesk")
        freshdesk.pd_freshdesk_proxy_get = proxy_get
        freshdesk.pd_freshdesk_download_attachment = download_attachment
        config = {
            "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
            "emails": ["stock@example.com"], "inboxes": ["sales@example.com"],
        }
        with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
            os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
        ), patch("time.sleep"):
            exec(_code(config, FRESHDESK_STAGE), {})

        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual((manifest["status"], manifest["ticket_id"]), ("success", 10))
        self.assertEqual(manifest["historical_inbox_fallbacks"], 1)

    def test_viktor_freshdesk_stage_falls_back_to_verified_public_conversation(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        ticket = {
            "id": 10, "subject": "Inventory update", "created_at": "2026-10-10T00:00:00Z",
            "updated_at": "2026-10-11T00:00:00Z", "requester": {"email": "stock@example.com"},
            "to_emails": ["sales@example.com"], "description_text": "SKU: A-1, quantity: 4",
            "attachments": [], "conversations": [
                {"id": 2, "incoming": False, "private": False, "body_text": "Agent reply"},
                {"id": 3, "incoming": True, "private": True, "from_email": "stock@example.com", "body_text": "secret"},
            ],
        }
        older_ticket = {
            "id": 9, "subject": "Inventory update", "created_at": "2026-10-01T00:00:00Z",
            "updated_at": "2026-10-01T00:00:00Z", "requester": {"email": "stock@example.com"},
            "to_emails": ["sales@example.com"],
            "attachments": [{"id": 9, "name": "older-inventory.csv"}],
        }
        detail_calls = []

        async def proxy_get(*, url, query_params):
            if url == "/api/v2/email_configs":
                return [{"id": 1, "email": "sales@example.com"}]
            if url == "/api/v2/tickets":
                return [
                    {key: item[key] for key in ("id", "subject", "created_at", "updated_at")}
                    for item in (older_ticket, ticket)
                ]
            detail_calls.append(url)
            if url != "/api/v2/tickets/10":
                raise AssertionError("an older ticket must not be fetched")
            return ticket

        async def download_attachment(**_kwargs):
            raise AssertionError("conversation fallback must not download an attachment")

        freshdesk = types.ModuleType("pd_freshdesk")
        freshdesk.pd_freshdesk_proxy_get = proxy_get
        freshdesk.pd_freshdesk_download_attachment = download_attachment
        config = {
            "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
            "vendor_names": ["Managed Vendor"], "emails": ["stock@example.com"],
            "inboxes": ["sales@example.com"],
        }
        with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
            os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
        ), patch("time.sleep"):
            exec(_code(config, FRESHDESK_STAGE), {})
        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        conversation = json.loads((output / "conversation.json").read_text(encoding="utf-8"))
        self.assertEqual((manifest["status"], manifest["source_kind"]), ("success", "conversation"))
        self.assertEqual(manifest["ticket_id"], 10)
        self.assertEqual(detail_calls, ["/api/v2/tickets/10"])
        self.assertEqual(len(conversation["messages"]), 1)
        self.assertNotIn("Agent reply", json.dumps(conversation))
        self.assertNotIn("secret", json.dumps(conversation))

    def test_viktor_freshdesk_stage_accepts_return_conversation_but_rejects_out_of_office(self):
        cases = (
            ("Return request for order 123", "Please send a return label for this item.", "success", True),
            ("Automatic reply: NEW ORDER", "I am out of office, will not be available, and will reply upon my return.", "error", False),
        )
        for subject, body, expected_status, expected_return in cases:
            with self.subTest(subject=subject):
                root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
                output = root / "output"
                output.mkdir(parents=True)
                self.addCleanup(shutil.rmtree, root, True)
                auto_reply = subject.startswith("Automatic reply:")
                ticket = {
                    "id": 10, "subject": subject, "created_at": "2026-10-10T00:00:00Z",
                    "updated_at": "2026-10-11T00:00:00Z", "requester": {"email": "stock@example.com"},
                    "to_emails": ["sales@example.com"], "description_text": body,
                    "attachments": [{"id": 7, "name": "inventory.csv"}] if auto_reply else [],
                    "conversations": [],
                }
                detail_calls = []

                async def proxy_get(*, url, query_params):
                    if url == "/api/v2/email_configs":
                        return [{"id": 1, "email": "sales@example.com"}]
                    if url == "/api/v2/tickets":
                        return [
                            {key: item[key] for key in ("id", "subject", "created_at", "updated_at")}
                            for item in (ticket,)
                        ]
                    detail_calls.append(url)
                    if url != "/api/v2/tickets/10":
                        raise AssertionError("an older relevant ticket must not be fetched")
                    return ticket

                async def download_attachment(**_kwargs):
                    raise AssertionError("conversation tests must not download an attachment")

                freshdesk = types.ModuleType("pd_freshdesk")
                freshdesk.pd_freshdesk_proxy_get = proxy_get
                freshdesk.pd_freshdesk_download_attachment = download_attachment
                config = {
                    "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
                    "vendor_names": ["Managed Vendor"], "emails": ["stock@example.com"],
                    "inboxes": ["sales@example.com"],
                }
                with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
                    os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
                ), patch("time.sleep"):
                    exec(_code(config, FRESHDESK_STAGE), {})

                manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
                self.assertEqual(detail_calls, ["/api/v2/tickets/10"])
                self.assertEqual(manifest["status"], expected_status)
                self.assertEqual(bool(manifest.get("return_related")), expected_return)
                if expected_return:
                    self.assertFalse(manifest["inventory_related"])
                else:
                    self.assertEqual(manifest["failure_code"], "auto_reply_ticket")
                    self.assertEqual(manifest["auto_reply_rejections"], 1)
                    self.assertFalse((output / "conversation.json").exists())

    def test_return_source_is_saved_for_review_without_shopify_inventory_work(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        source = root / "vendor-coverage" / "10" / "7_returns.csv"
        source.parent.mkdir(parents=True)
        source.write_text("Order,Reason\n123,Customer return\n", encoding="utf-8")
        self.addCleanup(shutil.rmtree, root, True)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        relative = source.relative_to(root).as_posix()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch(
            "services.viktor.vendor_coverage.settings.UPLOADS_DIR", str(root),
        ):
            ensure_vendor_coverage_schema()
            conn.execute("INSERT INTO vendor_settings(canonical_name) VALUES ('Managed Vendor')")
            conn.execute(
                """
                INSERT INTO vendor_source_files(
                    id,source_key,ticket_id,attachment_id,vendor_name,subject,original_name,stored_path,sha256,
                    revision,received_at,parse_status,classification,parser_metadata_json
                ) VALUES (1,'return-source',10,'7','Managed Vendor','Return request','returns.csv',?,?,1,
                          '2026-10-11T00:00:00Z','staging','unknown',?)
                """,
                (relative, digest, json.dumps({
                    "viktor_workspace_path": "/work/vendor-coverage/managed/source.csv",
                    "source_kind": "attachment", "inventory_related": False, "return_related": True,
                })),
            )
            conn.commit()
            with patch(
                "services.viktor.vendor_coverage_stages.normalize_attachment",
                side_effect=AssertionError("return sources must not enter inventory parsing"),
            ):
                parsed = _parse_file(1)
            overview = get_overview()

        row = conn.execute(
            "SELECT parse_status,classification FROM vendor_source_files WHERE id=1"
        ).fetchone()
        self.assertEqual(parsed["classification"], "return_review")
        self.assertEqual(tuple(row), ("stored_review", "return_review"))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM vendor_work_batches").fetchone()[0], 0)
        self.assertEqual(overview["return_sources"][0]["id"], 1)
        conn.close()

    def test_viktor_freshdesk_stage_rejects_unidentified_shared_sender_attachment(self):
        root = Path(__file__).resolve().parents[2] / "uploads" / f"test_{uuid.uuid4().hex}"
        output = root / "output"
        output.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root, True)
        ticket = {
            "id": 10, "subject": "Daily inventory update", "created_at": "2026-10-10T00:00:00Z",
            "updated_at": "2026-10-10T00:00:00Z", "requester": {"email": "shared@example.com"},
            "to_emails": ["sales@example.com"],
            "attachments": [{"id": 7, "name": "other-brand-inventory.csv"}],
        }

        async def proxy_get(*, url, query_params):
            if url == "/api/v2/email_configs":
                return [{"id": 1, "email": "sales@example.com"}]
            if url == "/api/v2/tickets":
                return [{key: ticket[key] for key in ("id", "subject", "created_at", "updated_at")}]
            return ticket

        async def download_attachment(**_kwargs):
            raise AssertionError("an ambiguous shared-sender attachment must not be downloaded")

        freshdesk = types.ModuleType("pd_freshdesk")
        freshdesk.pd_freshdesk_proxy_get = proxy_get
        freshdesk.pd_freshdesk_download_attachment = download_attachment
        config = {
            "workspace_key": str(root / "workspace"), "vendor": "Managed Vendor",
            "vendor_names": ["Managed Vendor"], "emails": ["shared@example.com"],
            "shared_emails": ["shared@example.com"], "inboxes": ["sales@example.com"],
        }
        with patch.dict(sys.modules, {"pd_freshdesk": freshdesk}), patch.dict(
            os.environ, {"VIKTOR_OUTPUT_DIR": str(output)}
        ), patch("time.sleep"):
            exec(_code(config, FRESHDESK_STAGE), {})
        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["failure_code"], "vendor_mismatch")

    def test_stale_shopify_check_preserves_previous_observation(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.executescript("""
            CREATE TABLE vendor_verifications (
                id INTEGER PRIMARY KEY,batch_id INTEGER,expected_change_id INTEGER,shopify_store TEXT,phase TEXT,
                result TEXT,expected_json TEXT,observed_json TEXT,error TEXT,checked_by INTEGER,
                checked_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE vendor_expected_changes (
                id INTEGER PRIMARY KEY,verification_status TEXT,observed_value TEXT,shopify_product_id TEXT,
                shopify_variant_id TEXT,shopify_inventory_item_id TEXT,updated_at TEXT
            );
            INSERT INTO vendor_expected_changes VALUES (1,'verified','{"found": true, "price": "10.00"}',NULL,NULL,NULL,NULL);
        """)

        @contextmanager
        def fake_db(*, write=False):
            yield conn
            if write:
                conn.commit()

        change = {
            "id": 1, "approval_status": "approved", "sku": "SKU-1", "style": "", "color": "", "size": "",
            "shopify_store": "tdo", "field_name": "price", "expected_value": "10.00",
            "inventory_location_id": None, "inventory_mode": "snapshot", "observed_value": '{"found": true, "price": "10.00"}',
            "viktor_activity_id": None,
        }
        batch = {"id": 2, "vendor_name": "Managed Vendor", "approval_status": "approved", "viktor_status": "completed", "changes": [change]}
        with patch("services.viktor.vendor_coverage.get_batch", side_effect=[batch, batch]), patch(
            "services.viktor.vendor_coverage.get_db", fake_db
        ), patch("services.viktor.vendor_coverage._live_variant", return_value=(None, "Shopify unavailable")), patch(
            "services.viktor.vendor_coverage.refresh_batch_states"
        ), patch("services.viktor.vendor_coverage._event"):
            _check_batch_shopify(2, phase="final")
        row = conn.execute("SELECT verification_status,observed_value FROM vendor_expected_changes WHERE id=1").fetchone()
        self.assertEqual(row["verification_status"], "stale")
        self.assertEqual(row["observed_value"], '{"found": true, "price": "10.00"}')
        self.assertEqual(conn.execute("SELECT observed_json FROM vendor_verifications").fetchone()[0], '{"found": true, "price": "10.00"}')
        conn.close()

    def test_final_verification_requires_completed_viktor_work(self):
        with patch("services.viktor.vendor_coverage.get_batch", return_value={"approval_status": "pending", "viktor_status": "not_started"}):
            with self.assertRaisesRegex(ValueError, "after approved Viktor work"):
                verify_batch(1)

    def test_download_path_cannot_escape_vendor_upload_folder(self):
        class FakeConnection:
            def execute(self, *_args):
                return self

            def fetchone(self):
                return {"stored_path": "../secret.txt", "original_name": "secret.txt"}

        @contextmanager
        def fake_db(*, write=False):
            yield FakeConnection()

        with patch("services.viktor.vendor_coverage.get_db", fake_db), patch("services.viktor.vendor_coverage.settings.UPLOADS_DIR", "C:/safe/uploads"):
            with self.assertRaises(KeyError):
                source_file_download(1)


if __name__ == "__main__":
    unittest.main()
