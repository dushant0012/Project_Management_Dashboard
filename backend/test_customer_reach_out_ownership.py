"""Run from backend/: python -B -m unittest -v test_customer_reach_out_ownership.

Uses temporary databases and the real Work/Overview queries, never app.db.
"""
from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from audit import AuditLogError, record_audit
from fastapi import HTTPException
from pydantic import ValidationError
from scripts.export_reach_out_review import build_report
from services import customer_reach_outs as outreach
from services.customer_identity import register_sqlite_functions

ADMIN = {"id": 1, "role": "admin", "name": "Reviewer"}
REASON = "Original sender confirmed the recipient and store account"


class ReachOutOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="reach-out-ownership-")
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / "test.db"
        with self.connection() as conn:
            conn.executescript("""
                CREATE TABLE customer_master (
                    id INTEGER PRIMARY KEY, store TEXT, source_customer_id TEXT, customer_name TEXT,
                    customer_email TEXT, customer_email_override TEXT, customer_phone TEXT,
                    customer_phone_override TEXT, customer_company TEXT, customer_company_override TEXT,
                    communication_preference TEXT, last_order_date TEXT, shopify_top_order_name TEXT);
                CREATE TABLE customer_reach_outs (
                    id INTEGER PRIMARY KEY, customer_id INTEGER, customer_key TEXT, occurred_at TEXT,
                    author_name TEXT, channel TEXT, worked INTEGER, outcome TEXT, notes TEXT,
                    user_id INTEGER, created_at TEXT, created_by TEXT);
                CREATE TABLE customer_reach_out_channels (key TEXT PRIMARY KEY, label TEXT);
                CREATE TABLE customer_reach_out_outcomes (key TEXT PRIMARY KEY, label TEXT, created_by TEXT);
                CREATE TABLE customer_reach_out_assignees (name TEXT);
                CREATE TABLE audit_logs (
                    id INTEGER PRIMARY KEY, user_id INTEGER, user_role TEXT, action TEXT, resource_type TEXT,
                    resource_id TEXT, old_value TEXT, new_value TEXT, reason TEXT, ip_address TEXT, created_at TEXT);
            """)
            outreach.ensure_schema(conn)
            conn.executescript("""
                INSERT INTO customer_master (id, store, source_customer_id, customer_name, customer_email) VALUES
                    (1, 'FAIRE', 'faire:1', 'Shared Customer', NULL),
                    (2, 'KOS', 'kos:2', 'shared customer', 'business@example.test'),
                    (3, 'WDO', 'wdo:3', 'Shared Customer', 'personal@example.test'),
                    (4, 'FAIRE', 'faire:4', 'Unique Customer', 'unique@example.test'),
                    (5, 'WDO', 'wdo:5', ' Unique  Customer ', 'UNIQUE@example.test'),
                    (6, 'FAIRE', 'faire:6', 'Missing Email', NULL),
                    (7, 'KOS', 'kos:7', 'Missing Email', 'only@example.test'),
                    (8, 'KOS', 'kos:8', 'Source Conflict', 'same@example.test'),
                    (9, 'KOS', 'kos:9', 'Source Conflict', 'same@example.test'),
                    (10, 'FAIRE', 'faire:10', 'Source Conflict', NULL),
                    (11, 'FAIRE', 'faire:11', '', NULL),
                    (12, 'KOS', 'kos:12', '', NULL),
                    (13, 'FAIRE', 'faire:13', 'Solo Customer', 'solo@example.test');
                INSERT INTO customer_reach_outs(id, customer_id, customer_key, occurred_at, author_name, channel, worked, outcome, notes) VALUES
                    (11, NULL, 'Shared Customer', '2026-09-12T00:43+05:30', 'soniya', 'instagram', 0, 'no_response', 'Sent a message'),
                    (12, NULL, 'Shared Customer', '2026-10-03T05:20+05:30', 'carol', 'sms', 1, 'sent_info', 'New arrivals'),
                    (13, 3, 'Shared Customer', '2026-11-01T12:00Z', 'carol', 'sms', 1, 'sent_info', 'WDO only'),
                    (14, NULL, 'Unique Customer', '2026-10-05T12:00Z', 'soniya', 'email', 1, 'sent_info', 'First email'),
                    (15, NULL, ' Unique  Customer ', '2026-10-08T12:00Z', 'carol', 'sms', 1, 'sent_info', 'Second contact'),
                    (16, 4, 'Unique Customer', '2026-10-10T12:00Z', 'carol', 'email', 1, 'sent_info', 'Already linked'),
                    (17, NULL, 'Missing Email', '2026-10-01T12:00Z', 'carol', 'phone', 1, 'sent_info', ''),
                    (18, NULL, 'Source Conflict', '2026-10-02T12:00Z', 'carol', 'email', 1, 'sent_info', 'Unresolved'),
                    (19, 8, 'Source Conflict', '2026-10-03T12:00Z', 'carol', 'sms', 1, 'sent_info', 'Account 8 only'),
                    (20, NULL, '', '2026-10-03T12:00Z', 'carol', 'sms', 1, 'sent_info', 'No name'),
                    (21, NULL, 'Solo Customer', '2026-10-05T12:00Z', 'carol', 'sms', 1, 'sent_info', 'First contact'),
                    (22, NULL, 'Solo Customer', '2026-10-08T12:00Z', 'carol', 'email', 1, 'sent_info', 'Second contact');
            """)
        self.patch = patch.object(outreach, "get_db", self.connection)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    @contextmanager
    def connection(self, *args, **kwargs):
        conn = sqlite3.connect(self.db)
        conn.row_factory = sqlite3.Row
        register_sqlite_functions(conn)
        try:
            with conn:
                if kwargs.get("write"):
                    conn.execute("BEGIN IMMEDIATE")
                yield conn
        finally:
            conn.close()

    def startup(self):
        outreach.ensure_schema()

    def snapshot(self):
        with self.connection() as conn:
            return [dict(row) for row in conn.execute("SELECT * FROM customer_reach_outs ORDER BY id")]

    def audits(self):
        with self.connection() as conn:
            return [dict(row) for row in conn.execute("SELECT * FROM audit_logs ORDER BY id")]

    def seed_person_inference(self, owners):
        original = [row for row in self.snapshot() if row["id"] in owners]
        with self.connection() as conn:
            record_audit(user=None, action="customer.reach_out.ownership_repair", resource_type="reach_out",
                         resource_id="legacy_unambiguous", old_value=original,
                         new_value=[{"id": key, "customer_id": value} for key, value in owners.items()],
                         reason="Earlier person-level migration", conn=conn)
            conn.executemany("UPDATE customer_reach_outs SET customer_id=? WHERE id=?",
                             [(owner, entry) for entry, owner in owners.items()])

    def summaries(self):
        return {row["id"]: row for row in outreach.summaries(list(range(1, 14)))["customers"]}

    def assert_consistent(self):
        for customer_id, summary in self.summaries().items():
            with self.subTest(customer_id=customer_id):
                page = outreach.list_entries(customer_id)
                work = page["summary"]
                self.assertEqual(work["count"], summary["reach_out_count"])
                self.assertEqual(work["unverifiedCount"], summary["reach_out_unverified_count"])
                self.assertEqual(work["channels"], summary["reach_out_channels"])
                self.assertEqual(work["lastAt"], summary["last_reach_out_at"])
                self.assertEqual(page["total"], work["count"])
                self.assertTrue(all(not row["legacy_ambiguous"] for row in page["reach_outs"]))
                self.assertEqual(page["reach_outs"][0]["occurred_at"] if page["reach_outs"] else None, work["lastAt"])

    def test_general_backfill_preserves_history_and_is_idempotent(self):
        original, revision = self.snapshot(), outreach.revision()
        self.assert_consistent()
        self.startup()
        owners = {21: 13, 22: 13}
        expected = [{**row, "customer_id": owners[row["id"]]} if row["id"] in owners else row for row in original]
        self.assertEqual(self.snapshot(), expected)
        self.assertEqual(outreach.revision(), revision + 2)
        audit = self.audits()
        self.assertEqual(len(audit), 1)
        self.assertEqual(json.loads(audit[0]["old_value"]), [row for row in original if row["id"] in owners])
        self.assert_consistent()
        self.assertEqual(self.summaries()[1]["reach_out_unverified_count"], 2)
        self.assertIsNone(self.summaries()[1]["last_reach_out_at"])
        self.assertEqual(self.summaries()[4]["reach_out_count"], 1)
        self.assertEqual(self.summaries()[5]["reach_out_count"], 0)
        self.assertEqual(self.summaries()[13]["reach_out_count"], 2)
        revision = outreach.revision()
        self.startup()
        self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (expected, revision, audit))

    def test_same_store_source_conflicts_stay_separate_everywhere(self):
        self.startup()
        work = outreach.list_entries(9)
        self.assertEqual(work["summary"]["customerIds"], [9])
        self.assertEqual(work["reach_outs"], [])
        review = outreach.list_entries(9, review=True, user=ADMIN)
        self.assertEqual([row["id"] for row in review["reach_outs"]], [18])
        self.assertTrue(review["reach_outs"][0]["legacy_ambiguous"])
        self.assertEqual(work["summary"]["count"], 0)
        self.assert_consistent()

    def test_cross_store_inferences_return_to_review_but_manual_choices_stay(self):
        self.seed_person_inference({14: 4, 15: 4, 17: 6, 21: 13})
        with self.connection() as conn:
            conn.execute("UPDATE customer_reach_outs SET customer_id=NULL WHERE id=15")
        outreach.assign_owner(15, 4, ADMIN, REASON)
        original, revision = self.snapshot(), outreach.revision()
        self.startup()
        changes = {14: None, 17: None, 22: 13}
        expected = [{**row, "customer_id": changes[row["id"]]} if row["id"] in changes else row for row in original]
        self.assertEqual(self.snapshot(), expected)
        self.assertEqual(outreach.revision(), revision + 3)
        repair = next(row for row in self.audits() if row["action"] == "customer.reach_out.store_scope_repair")
        self.assertEqual(json.loads(repair["old_value"]), [row for row in original if row["id"] in (14, 17)])
        self.assert_consistent()
        audits, revision = self.audits(), outreach.revision()
        self.startup()
        self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (expected, revision, audits))

    def test_correction_does_not_overwrite_a_different_current_owner(self):
        self.seed_person_inference({14: 4})
        with self.connection() as conn:
            conn.execute("UPDATE customer_reach_outs SET customer_id=5 WHERE id=14")
        self.startup()
        self.assertEqual(next(row for row in self.snapshot() if row["id"] == 14)["customer_id"], 5)
        self.assertFalse(any(row["action"] == "customer.reach_out.store_scope_repair" for row in self.audits()))
        self.assert_consistent()

    def test_admin_can_confirm_another_store_from_the_candidate_accounts(self):
        work = outreach.list_entries(1, review=True, user=ADMIN)
        self.assertEqual(work["ownership_target"]["store"], "FAIRE")
        self.assertEqual(work["ownership_candidates"][0]["id"], 1)
        self.assertEqual({row["store"] for row in work["ownership_candidates"]}, {"FAIRE", "KOS", "WDO"})
        outreach.assign_owner(12, 2, ADMIN, REASON)
        summaries = self.summaries()
        self.assertEqual(summaries[2]["last_reach_out_at"], "2026-10-03T05:20+05:30")
        self.assertIsNone(summaries[1]["last_reach_out_at"])
        self.assertEqual(summaries[3]["last_reach_out_at"], "2026-11-01T12:00Z")
        self.assertNotIn(12, [row["id"] for row in outreach.list_entries(1)["reach_outs"]])
        self.assert_consistent()

    def test_administrator_resolves_any_legacy_entry_without_overwriting(self):
        original = self.snapshot()
        result = outreach.assign_owner(11, 1, ADMIN, REASON)
        self.assertFalse(result["replayed"])
        expected = [{**row, "customer_id": 1} if row["id"] == 11 else row for row in original]
        self.assertEqual(self.snapshot(), expected)
        self.assertEqual(json.loads(self.audits()[0]["old_value"]), original[0])
        self.assertEqual(self.audits()[0]["user_id"], ADMIN["id"])
        self.assertEqual(self.audits()[0]["reason"], REASON)
        summaries = self.summaries()
        self.assertEqual(summaries[1]["reach_out_count"], 1)
        self.assertEqual(summaries[1]["reach_out_unverified_count"], 1)
        self.assertEqual(summaries[2]["reach_out_count"], 0)
        self.assertEqual(summaries[2]["reach_out_unverified_count"], 1)
        revision, audits = outreach.revision(), self.audits()
        self.assertTrue(outreach.assign_owner(11, 1, ADMIN, REASON)["replayed"])
        self.assertEqual((outreach.revision(), self.audits()), (revision, audits))
        with self.assertRaises(HTTPException) as error:
            outreach.assign_owner(11, 2, ADMIN, REASON)
        self.assertEqual(error.exception.status_code, 409)
        self.assert_consistent()

    def test_invalid_or_unauthorized_assignment_never_changes_data(self):
        original, revision = self.snapshot(), outreach.revision()
        for entry, customer, user, status in ((11, 1, {"role": "user"}, 403), (999, 1, ADMIN, 404),
                                               (11, 999, ADMIN, 404), (11, 4, ADMIN, 400), (13, 1, ADMIN, 409)):
            with self.subTest(entry=entry, customer=customer, status=status):
                with self.assertRaises(HTTPException) as error:
                    outreach.assign_owner(entry, customer, user, REASON)
                self.assertEqual(error.exception.status_code, status)
                self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (original, revision, []))

    def test_new_entry_and_delete_keep_work_and_overview_consistent(self):
        self.startup()
        entry = outreach.ReachOutCreate(customer_id=9, request_id=uuid4(), occurred_at="2026-11-12T12:00:00+05:30",
                                        author_name="Reviewer", channel="sms", worked=True, outcome="sent_info", notes="New work")
        result = outreach.create_entry(entry, ADMIN)
        self.assertEqual(self.summaries()[9]["reach_out_count"], 1)
        self.assertEqual(self.summaries()[8]["reach_out_count"], 1)
        self.assert_consistent()
        outreach.delete_entry(result["id"])
        self.assertEqual(self.summaries()[9]["reach_out_count"], 0)
        self.assert_consistent()

    def test_same_email_in_other_store_never_receives_dates_or_preferences(self):
        with self.connection() as conn:
            conn.execute("UPDATE customer_master SET communication_preference='Email' WHERE id=4")
            conn.execute("UPDATE customer_master SET communication_preference='Phone' WHERE id=5")
        created = []
        for stamp, channel in (("2026-11-12T20:30:00+05:30", "whatsapp"), ("2026-11-12T16:00:00Z", "email")):
            entry = outreach.ReachOutCreate(customer_id=4, request_id=uuid4(), occurred_at=stamp,
                                            author_name="Reviewer", channel=channel, worked=True, outcome="sent_info")
            created.append(outreach.create_entry(entry, ADMIN)["id"])
        self.assertEqual(self.summaries()[4]["last_reach_out_at"], "2026-11-12T16:00:00Z")
        tie = outreach.ReachOutCreate(customer_id=4, request_id=uuid4(), occurred_at="2026-11-12T12:00:00-04:00",
                                      author_name="Reviewer", channel="email")
        outreach.create_entry(tie, ADMIN)
        self.assertEqual(self.summaries()[4]["last_reach_out_at"], "2026-11-12T12:00:00-04:00")
        self.assertEqual(self.summaries()[5]["reach_out_count"], 0)
        self.assertIsNone(self.summaries()[5]["last_reach_out_at"])
        self.assertEqual(outreach.list_entries(4)["summary"]["customerIds"], [4])
        self.assertEqual(self.summaries()[4]["communication_preference"], "Email, WhatsApp")
        self.assertEqual(self.summaries()[5]["communication_preference"], "Phone")
        outreach.delete_entry(created[0])
        self.assertEqual(self.summaries()[4]["communication_preference"], "Email")
        self.assertEqual(self.summaries()[5]["communication_preference"], "Phone")
        self.assert_consistent()

    def test_display_channels_include_verified_history_without_rewriting_preferences(self):
        with self.connection() as conn:
            conn.execute("UPDATE customer_master SET communication_preference='Phone' WHERE id=13")
            conn.execute("INSERT INTO customer_reach_out_channels(key,label) VALUES('live_chat','Live chat')")
            conn.execute("INSERT INTO customer_reach_outs(customer_id,customer_key,occurred_at,channel,worked) VALUES(13,'Solo Customer','2026-11-12T12:00Z','live_chat',1)")
        summaries = self.summaries()
        self.assertEqual(summaries[13]["reach_out_channels"], ["Email", "Live chat", "SMS"])
        self.assertEqual(summaries[13]["communication_preference"], "Phone")
        self.assertEqual(summaries[3]["reach_out_channels"], ["SMS"])
        self.assertEqual(summaries[1]["reach_out_channels"], [])
        self.assertEqual(summaries[2]["reach_out_channels"], [])
        self.assertEqual(summaries[5]["reach_out_channels"], [])
        with self.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM customer_master WHERE communication_preference IS NOT NULL").fetchone()[0], 1)
        self.assert_consistent()

    def test_deleting_last_unassigned_entry_never_changes_a_candidate_account_preference(self):
        with self.connection() as conn:
            conn.execute("UPDATE customer_master SET communication_preference='SMS' WHERE id IN (1,2,3)")
        outreach.delete_entry(11)
        outreach.delete_entry(12)
        self.assertEqual([self.summaries()[cid]["communication_preference"] for cid in (1,2,3)], ["SMS"] * 3)
        self.assertEqual(self.summaries()[3]["reach_out_count"], 1)
        self.assert_consistent()

    def test_account_without_a_store_is_never_automatically_or_manually_linked(self):
        with self.connection() as conn:
            conn.execute("UPDATE customer_master SET store='' WHERE id=13")
        self.startup()
        self.assertTrue(all(row["customer_id"] is None for row in self.snapshot() if row["id"] in (21, 22)))
        self.assertEqual(self.summaries()[13]["reach_out_unverified_count"], 2)
        with self.assertRaises(HTTPException) as error:
            outreach.assign_owner(21, 13, ADMIN, REASON)
        self.assertEqual(error.exception.status_code, 400)
        entry = outreach.ReachOutCreate(customer_id=13, request_id=uuid4(), occurred_at="2026-11-12T12:00:00Z",
                                        author_name="Reviewer", channel="sms")
        with self.assertRaises(HTTPException) as error:
            outreach.create_entry(entry, ADMIN)
        self.assertEqual(error.exception.status_code, 400)
        self.assert_consistent()

    def test_failed_backup_rolls_back_both_automatic_and_manual_linking(self):
        original, revision = self.snapshot(), outreach.revision()
        with self.connection() as conn:
            conn.execute("CREATE TRIGGER reject_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        for operation in (self.startup, lambda: outreach.assign_owner(11, 1, ADMIN, REASON)):
            with self.assertRaises(AuditLogError):
                operation()
            self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (original, revision, []))

    def test_failed_update_rolls_back_history_backup_and_revision(self):
        original, revision = self.snapshot(), outreach.revision()
        with self.connection() as conn:
            conn.execute("""CREATE TRIGGER reject_repair BEFORE UPDATE ON customer_reach_outs
                BEGIN SELECT RAISE(ABORT, 'test failure'); END""")
        for operation in (self.startup, lambda: outreach.assign_owner(11, 1, ADMIN, REASON)):
            with self.assertRaises(sqlite3.IntegrityError):
                operation()
            self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (original, revision, []))

    def test_failed_correction_preserves_original_links_and_audit(self):
        self.seed_person_inference({14: 4})
        original, revision, audit = self.snapshot(), outreach.revision(), self.audits()
        with self.connection() as conn:
            conn.execute("""CREATE TRIGGER reject_correction BEFORE UPDATE ON customer_reach_outs
                WHEN NEW.customer_id IS NULL BEGIN SELECT RAISE(ABORT, 'test failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.startup()
        self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (original, revision, audit))

    def test_account_history_and_admin_review_are_separate_paginated_views(self):
        account = outreach.list_entries(3)
        self.assertEqual([row["id"] for row in account["reach_outs"]], [13])
        self.assertEqual(account["ownership_candidates"], [])
        review = outreach.list_entries(3, review=True, user=ADMIN, limit=1)
        self.assertEqual((review["total"], review["summary"]), (2, account["summary"]))
        self.assertEqual([row["id"] for row in review["reach_outs"]], [12])
        self.assertEqual([row["id"] for row in outreach.list_entries(3, review=True, user=ADMIN, limit=1, offset=1)["reach_outs"]], [11])
        for user in (None, {"role": "user"}, {"role": "manager"}):
            with self.assertRaises(HTTPException) as error:
                outreach.list_entries(3, review=True, user=user)
            self.assertEqual(error.exception.status_code, 403)
        outreach.assign_owner(12, 2, ADMIN, REASON)
        for customer in (1, 2, 3):
            self.assertEqual([row["id"] for row in outreach.list_entries(customer, review=True, user=ADMIN)["reach_outs"]], [11])
        self.assertEqual([row["id"] for row in outreach.list_entries(2)["reach_outs"]], [12])
        self.assert_consistent()

    def test_initial_customer_specific_repair_is_reviewed_without_losing_history(self):
        original = [row for row in self.snapshot() if row["id"] in (11, 12)]
        with self.connection() as conn:
            record_audit(user=None, action="customer.reach_out.ownership_repair", resource_type="reach_out",
                         resource_id="faire:1", old_value=original, new_value={"customer_id": 1, "reach_out_ids": [11, 12]},
                         reason="Earlier screenshot-based repair", conn=conn)
            conn.execute("UPDATE customer_reach_outs SET customer_id=1 WHERE id IN (11,12)")
            record_audit(user=ADMIN, action="customer.reach_out.owner_verified", resource_type="reach_out",
                         resource_id=12, new_value={"customer_id": 1}, reason=REASON, conn=conn)
        self.startup()
        self.assertEqual([row for row in self.snapshot() if row["id"] == 11], [original[0]])
        self.assertEqual(next(row for row in self.snapshot() if row["id"] == 12)["customer_id"], 1)
        audit, revision, snapshot = self.audits(), outreach.revision(), self.snapshot()
        self.startup()
        self.assertEqual((self.audits(), outreach.revision(), self.snapshot()), (audit, revision, snapshot))
        self.assert_consistent()

    def test_ownership_confirmation_requires_a_recorded_reason(self):
        original, revision = self.snapshot(), outreach.revision()
        for reason in ("", "   ", "x" * 501):
            with self.assertRaises(ValidationError):
                outreach.ReachOutOwnerUpdate(customer_id=1, reason=reason)
            with self.assertRaises(HTTPException) as error:
                outreach.assign_owner(11, 1, ADMIN, reason)
            self.assertEqual(error.exception.status_code, 400)
        self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (original, revision, []))

    def test_private_review_export_is_complete_and_read_only(self):
        self.startup()
        original, revision, audits = self.snapshot(), outreach.revision(), self.audits()
        with self.connection() as conn:
            report = build_report(conn)
        unresolved = [row for group in report["customers"] for row in group["entries"]]
        self.assertEqual(report["total_entries"], len(original))
        self.assertEqual({row["id"] for row in unresolved}, {row["id"] for row in original if row["customer_id"] is None})
        group = next(group for group in report["customers"] if group["customer_name"] == "Shared Customer")
        self.assertEqual({account["id"] for account in group["candidate_accounts"]}, {1, 2, 3})
        self.assertEqual((self.snapshot(), outreach.revision(), self.audits()), (original, revision, audits))


if __name__ == "__main__":
    unittest.main()
