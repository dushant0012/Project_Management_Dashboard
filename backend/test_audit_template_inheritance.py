import json
import sqlite3
import unittest
from contextlib import contextmanager
from unittest.mock import patch

from fastapi import HTTPException

from routes import audit_dashboard as audit, ops_health as health, panel_columns as columns


PARENT = audit.TEMPLATE_KEY
CHILD = audit.GOOGLE_HEALTH_KEY
SECOND_CHILD = "second_audit"
USER = {"id": 1, "name": "Tester", "role": "admin"}


def step(step_id, text=None, done=False):
    return {"id": step_id, "text": text or step_id, "done": done}


# The shipped default, read before any test patches it.
SHIPPED_PUSH_DEFAULT = audit.PUSH_NEW_CHECKS_TO_CHILDREN
SHIPPED_SHARE_DEFAULT = audit.SHARE_TEMPLATE_WITH_CHILDREN


class AuditTemplateInheritance(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE panel_custom_columns (
                id INTEGER PRIMARY KEY, panel_key TEXT, label TEXT, col_type TEXT, options_json TEXT,
                sort_order INTEGER, created_by TEXT, archived_at TEXT
            );
            CREATE TABLE panel_custom_values (
                column_id INTEGER, row_key TEXT, value TEXT, updated_by TEXT, updated_at TEXT,
                PRIMARY KEY (column_id, row_key)
            );
            CREATE TABLE item_overrides (
                scope TEXT, item_key TEXT, field TEXT, value TEXT, updated_by TEXT, updated_at TEXT,
                PRIMARY KEY (scope, item_key, field)
            );
            CREATE TABLE item_manual (
                id TEXT PRIMARY KEY, scope TEXT, column_key TEXT, title TEXT, created_by TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE item_subtasks (
                scope TEXT, item_key TEXT, subtasks_json TEXT, updated_by TEXT, updated_at TEXT,
                PRIMARY KEY (scope, item_key)
            );
            CREATE TABLE recycle_bin (id INTEGER PRIMARY KEY, restored_at TEXT, restored_by TEXT);
        """)
        # These tests cover how rows that ARE linked to the template behave (edits, deletes, restore, progress), so they run with
        # pushing switched on; test_new_template_checks_do_not_reach_children covers the shipped default.
        push = patch.object(audit, "PUSH_NEW_CHECKS_TO_CHILDREN", True)
        push.start()
        self.addCleanup(push.stop)
        share = patch.object(audit, "SHARE_TEMPLATE_WITH_CHILDREN", True)
        share.start()
        self.addCleanup(share.stop)
        for module, name, replacement in (
            (audit, "get_db", self.db), (audit, "_seed", lambda conn: None),
            (audit, "settings_user_names", list), (audit, "check_section_access", lambda *args, **kwargs: True),
            (audit, "_push_later", lambda *args: None), (columns, "get_db", self.db),
            (health, "get_db", self.db),
            (columns, "check_section_access", lambda *args, **kwargs: True),
        ):
            mock = patch.object(module, name, replacement)
            mock.start()
            self.addCleanup(mock.stop)
        mock = patch("routes.recycle_bin.record_deletion")
        mock.start()
        self.addCleanup(mock.stop)
        audit.ensure_audit_schema()

    @contextmanager
    def db(self, **kwargs):
        with self.conn:
            yield self.conn

    def register_second_child(self):
        mock = patch.dict(audit.AUDITS, {SECOND_CHILD: {**audit.AUDITS[CHILD], "local_code_prefix": "SC-"}})
        mock.start()
        self.addCleanup(mock.stop)
        audit.ensure_audit_schema()

    def items(self, key):
        return audit.list_items(key, USER)["items"]

    def create(self, key, name, **data):
        return audit.create_item(key, audit.ItemIn(data={"code": "MC-001", "check": name, **data}), USER)

    def save(self, key, item, field, value, previous=None):
        if not isinstance(value, str):
            value = json.dumps(value)
        if previous is not None and not isinstance(previous, str):
            previous = json.dumps(previous)
        return audit.update_field(key, item["id"], audit.FieldIn(field=field, value=value, previous_value=previous), USER)

    def test_parent_changes_and_recycle_bin_restore_follow_the_link(self):
        self.register_second_child()
        parent = self.create(PARENT, "Check stock")
        first, = self.items(CHILD)
        local = self.create(CHILD, "Check local stock")
        self.assertEqual(len(self.items(PARENT)), 1)
        self.assertEqual(len(self.items(SECOND_CHILD)), 1)

        self.save(CHILD, first, "status", "passed")
        self.save(CHILD, first, "check", "Local name")
        self.assertEqual(self.items(PARENT)[0]["data"]["check"], "Check stock")
        self.save(PARENT, parent, "check", "Check all stock")
        self.save(PARENT, parent, "status", "error")
        changed = next(item for item in self.items(CHILD) if item["id"] == first["id"])
        self.assertEqual(changed["data"]["check"], "Check all stock")
        self.assertEqual(changed["data"]["status"], "passed")
        self.assertEqual(self.items(SECOND_CHILD)[0]["data"], {"code": "MC-001", "check": "Check all stock", "status": "error"})

        audit.delete_item(PARENT, parent["id"], USER)
        self.assertEqual(self.items(CHILD), [local])
        self.assertEqual(self.items(SECOND_CHILD), [])
        with self.assertRaises(HTTPException) as error:
            self.save(CHILD, first, "status", "warning")
        self.assertEqual(error.exception.status_code, 404)
        with self.db() as conn:
            audit.apply_sync(conn, PARENT, [{"code": "MC-001", "check": "Stale sheet row"}], "Sheet")
            conn.execute("INSERT INTO recycle_bin (id) VALUES (1)")
        self.assertEqual(self.items(PARENT), [])
        audit.restore_deleted("audit_row", {"audit_key": PARENT, "item_id": parent["id"]}, bin_id=1, restored_by="Admin")
        restored = next(item for item in self.items(CHILD) if item["id"] == first["id"])
        self.assertEqual(restored["data"]["status"], "passed")

    def test_duplicate_check_names_are_checked_in_each_column(self):
        self.register_second_child()
        local = self.create(CHILD, "Check stock")
        with self.assertRaises(HTTPException) as duplicate:
            self.create(CHILD, " CHECK  STOCK ")
        self.assertEqual(duplicate.exception.status_code, 409)

        parent = self.create(PARENT, "Check stock")
        self.assertEqual(len(self.items(CHILD)), 2)
        self.assertIn(local["id"], [item["id"] for item in self.items(CHILD)])
        with self.assertRaises(HTTPException) as duplicate:
            self.create(PARENT, " CHECK  STOCK ", code="MC-002")
        self.assertEqual(duplicate.exception.status_code, 409)
        self.assertIn("in this column", duplicate.exception.detail)
        for key in [SECOND_CHILD, *audit.HEALTH_AUDIT_KEYS.values()]:
            with self.subTest(key=key):
                with self.assertRaises(HTTPException) as duplicate:
                    self.create(key, " CHECK  STOCK ")
                self.assertEqual(duplicate.exception.status_code, 409)
                self.assertEqual(len(self.items(key)), 1)

        self.create(PARENT, "Check stock", code="MC-002", status="error")
        group = audit.create_board_group(PARENT, audit.BoardGroupIn(name="Follow-up"), USER)
        self.create(PARENT, "Check stock", code="MC-003", board_group=group["key"])
        with self.assertRaises(HTTPException) as duplicate:
            self.create(PARENT, "CHECK STOCK", board_group=group["key"], status="passed")
        self.assertEqual(duplicate.exception.status_code, 409)
        self.create(CHILD, "Check stock", status="passed")

        another = self.create(PARENT, "Verify prices")
        with self.assertRaises(HTTPException) as duplicate:
            self.save(PARENT, another, "check", parent["data"]["check"])
        self.assertEqual(duplicate.exception.status_code, 409)
        self.save(PARENT, another, "status", "passed")
        another = self.save(PARENT, another, "check", parent["data"]["check"])
        with self.assertRaises(HTTPException) as duplicate:
            self.save(PARENT, another, "status", "error")
        self.assertEqual(duplicate.exception.status_code, 409)

    def test_manual_and_audit_health_cards_share_column_name_validation(self):
        with patch.object(health, "check_section_access", return_value=True):
            health.add_health_item("returns", health.ManualIn(column="review", title="Review the order"), USER)
            for status in (None, "warning"):
                with self.assertRaises(HTTPException) as duplicate:
                    health.add_health_item("returns", health.ManualIn(column="review", title=" REVIEW  THE ORDER ", audit_status=status), USER)
                self.assertEqual(duplicate.exception.status_code, 409)
            health.add_health_item("returns", health.ManualIn(column="other", title="Review the order"), USER)
            health.add_health_item("returns", health.ManualIn(column="audit:passed", title="Review the order", audit_status="passed"), USER)
            self.create(PARENT, "Check stock")
            health.add_health_item("returns", health.ManualIn(column="review", title="Check stock"), USER)
            with self.assertRaises(HTTPException) as duplicate:
                health.add_health_item("returns", health.ManualIn(column="audit:open", title="Check stock", audit_status="open"), USER)
            self.assertEqual(duplicate.exception.status_code, 409)
            audit.delete_board_column(audit.HEALTH_AUDIT_KEYS["returns"], "warning", USER, native_column_key="review")
            health.add_health_item("returns", health.ManualIn(column="review", title="Review the order", audit_status="warning"), USER)

    def test_subtask_titles_are_unique_per_check_even_for_stale_edits(self):
        one = step("first", "Verify the account")
        duplicate = step("second", " VERIFY   THE ACCOUNT ")
        with self.assertRaises(HTTPException) as conflict:
            self.create(PARENT, "Invalid check", subtasks=json.dumps([one, duplicate]))
        self.assertEqual(conflict.exception.status_code, 409)
        parent = self.create(PARENT, "Review account", subtasks=json.dumps([one]))
        with self.assertRaises(HTTPException) as conflict:
            self.save(PARENT, parent, "subtasks", [duplicate], [])
        self.assertEqual(conflict.exception.status_code, 409)
        child, = self.items(CHILD)
        with self.assertRaises(HTTPException) as conflict:
            self.save(CHILD, child, "subtasks", [one, duplicate], [one])
        self.assertEqual(conflict.exception.status_code, 409)
        self.create(CHILD, "Review second account", subtasks=json.dumps([one]))

    def test_source_health_card_rejects_duplicate_subtask_names(self):
        key = "check:original"
        one = step("first", "Read the sheet")
        duplicate = step("second", " READ THE SHEET ")
        source = {"columns": [{"cards": [{"id": "original", "key": key}]}], "checks": []}
        with (patch.object(health, "check_section_access", return_value=True),
              patch.object(health, "health_page", return_value=source),
              patch.object(health.item_subtasks, "get_db", self.db)):
            health.save_health_subtasks("returns", health.SubtasksIn(key=key, subtasks=[one]), USER)
            with self.assertRaises(HTTPException) as conflict:
                health.save_health_subtasks("returns", health.SubtasksIn(key=key, subtasks=[one, duplicate]), USER)
            self.assertEqual(conflict.exception.status_code, 409)
            self.assertEqual(health.item_subtasks.read_one("ops_health:returns", key), [one])

    def test_subtasks_keep_local_progress_and_ignore_stale_edits_to_removed_steps(self):
        original = [step("parent-a", "Check price")]
        parent = self.create(PARENT, "Check a listing", subtasks=json.dumps(original))
        first, = self.items(CHILD)
        child_steps = [step("parent-a", "Check price", True), step("child-a", "Check sale price")]
        self.save(CHILD, first, "subtasks", child_steps, original)
        updated = [step("parent-a", "Check price and currency"), step("parent-b", "Check quantity")]
        self.save(PARENT, parent, "subtasks", updated, original)
        self.assertEqual(json.loads(self.items(CHILD)[0]["data"]["subtasks"]),
                         [step("parent-a", "Check price and currency", True), child_steps[1], updated[1]])
        parent_progress = [updated[0], {**updated[1], "done": True}]
        self.save(PARENT, parent, "subtasks", parent_progress, updated)
        self.register_second_child()
        self.assertEqual(json.loads(self.items(SECOND_CHILD)[0]["data"]["subtasks"]), updated)

        self.save(PARENT, parent, "subtasks", parent_progress[1:], parent_progress)
        result = self.save(CHILD, first, "subtasks", [child_steps[0], {**child_steps[1], "done": True}], child_steps)
        self.assertEqual(json.loads(result["data"]["subtasks"]), [{**child_steps[1], "done": True}, updated[1]])
        self.assertEqual(json.loads(self.items(SECOND_CHILD)[0]["data"]["subtasks"]), updated[1:])

    def test_existing_checks_signals_and_custom_values_survive_migration(self):
        existing_step = step("original", done=True)
        child_panel = audit.audit_panel_key(CHILD)
        parent_panel = audit.audit_panel_key(PARENT)
        with self.db() as conn:
            conn.execute("INSERT INTO audit_items (id, audit_key, data_json) VALUES (8, ?, ?)", (
                CHILD, json.dumps({"code": "MC-001", "status": "passed", "subtasks": json.dumps([existing_step])})))
            conn.execute("INSERT INTO item_overrides (scope, item_key, field, value) VALUES ('audit', '8', 'signals', ?)",
                         (json.dumps({"light": "green"}),))
            conn.execute("INSERT INTO panel_custom_columns VALUES (3, ?, 'Notes', 'text', '[]', 0, 'Tester', NULL)", (child_panel,))
            conn.execute("INSERT INTO panel_custom_values VALUES (3, '8:original', 'Old note', 'Tester', NULL)")
        audit.ensure_audit_schema()
        audit.ensure_audit_schema()
        child, = self.items(CHILD)
        parent, = self.items(PARENT)
        self.assertEqual(child["id"], 8)
        self.assertEqual(child["data"]["status"], "passed")
        self.assertEqual(json.loads(child["data"]["subtasks"]), [existing_step])
        self.assertEqual(json.loads(parent["data"]["subtasks"]), [{**existing_step, "done": False}])
        self.assertEqual(json.loads(child["data"]["signals"])["light"], "green")
        self.save(CHILD, child, "signals", {"light": "green", "tags": ["Child"]}, {"light": "green"})
        self.save(PARENT, parent, "signals", {"light": "green", "tags": ["Shared"]}, {"light": "green"})
        self.assertEqual(set(json.loads(self.items(CHILD)[0]["data"]["signals"])["tags"]), {"Child", "Shared"})

        info = columns.list_columns(child_panel, USER)
        self.assertTrue(info["columns"][0]["inherited"])
        self.assertEqual(info["values"]["8:original"]["3"], "Old note")
        columns.save_value(child_panel, 3, columns.ValueIn(row_key="8:original", value="Child note"), USER)
        parent_row = f"{parent['id']}:original"
        self.assertEqual(columns.list_columns(parent_panel, USER)["values"][parent_row]["3"], "Old note")
        columns.save_value(parent_panel, 3, columns.ValueIn(row_key=parent_row, value="Parent note"), USER)
        self.assertEqual(columns.list_columns(child_panel, USER)["values"]["8:original"]["3"], "Parent note")

    def test_nothing_from_the_template_reaches_children_by_default(self):
        self.assertFalse(SHIPPED_SHARE_DEFAULT)
        parent = self.create(PARENT, "Original name")  # setUp links a copy into every child
        key = audit.HEALTH_AUDIT_KEYS["returns"]
        with patch.object(audit, "PUSH_NEW_CHECKS_TO_CHILDREN", SHIPPED_PUSH_DEFAULT), patch.object(audit, "SHARE_TEMPLATE_WITH_CHILDREN", SHIPPED_SHARE_DEFAULT):
            audit.update_field(PARENT, parent["id"], audit.FieldIn(field="check", value="Renamed on the template"), USER)
            copy = self.conn.execute("SELECT data_json FROM audit_items WHERE audit_key = ? AND template_item_id = ?", (key, parent["id"])).fetchone()
            self.assertEqual(json.loads(copy["data_json"])["check"], "Original name")
            audit.delete_item(PARENT, parent["id"], USER)
            self.assertEqual(len(audit.health_audit_items(key)), 1)

    def test_new_template_checks_do_not_reach_children(self):
        self.assertFalse(SHIPPED_PUSH_DEFAULT)
        with patch.object(audit, "PUSH_NEW_CHECKS_TO_CHILDREN", SHIPPED_PUSH_DEFAULT):
            parent = self.create(PARENT, "Added after the switch")
            for key in [CHILD, *audit.HEALTH_AUDIT_KEYS.values()]:
                rows = self.conn.execute("SELECT 1 FROM audit_items WHERE audit_key = ? AND template_item_id = ?", (key, parent["id"])).fetchall()
                self.assertEqual(rows, [], key)

    def test_health_cards_inherit_and_keep_local_items_and_progress(self):
        with patch.object(health, "check_section_access", return_value=True), \
             patch.object(health, "enforce_dashboard_feature"), \
             patch.object(health.item_subtasks, "read_all", return_value={}), \
             patch.object(health.item_subtasks, "read_overrides", return_value={"title": {}, "level": {}, "hidden": {}}), \
             patch.object(health.item_subtasks, "read_manual", return_value=[]):
            subtasks = [step("shared", "Check shipping")]
            parent = self.create(PARENT, "Shipping check", status="warning", subtasks=json.dumps(subtasks))

            def board(page):
                return health.health_subtasks(page, USER)["audit_template"]

            cards = {}
            for page in health.SUBTASK_PAGES:
                payload = board(page)
                self.assertEqual(list(payload["statuses"]), ["error", "warning", "passed", "open"])
                cards[page], = payload["items"]
                self.assertEqual(cards[page]["data"]["status"], "warning")
                self.assertTrue(cards[page]["inherited"])
            self.assertEqual(len({item["id"] for item in cards.values()}), len(health.SUBTASK_PAGES))

            returns_id = cards["returns"]["id"]
            local = health.add_health_item("returns", health.ManualIn(column="audit:open", title="Check expedited shipping", audit_status="open"), USER)
            health.update_health_audit_item("returns", returns_id, audit.FieldIn(field="status", value="passed"), USER)
            health.save_health_subtasks("returns", health.SubtasksIn(key=f"audit:{returns_id}", previous=subtasks,
                                        subtasks=[{**subtasks[0], "done": True}, step("returns-only")]), USER)
            with self.assertRaises(HTTPException):
                health.update_health_audit_item("listings", returns_id, audit.FieldIn(field="status", value="passed"), USER)
            with self.assertRaises(HTTPException):
                audit._public_audit(audit.HEALTH_AUDIT_KEYS["returns"])

            self.save(PARENT, parent, "status", "error")
            self.save(PARENT, parent, "subtasks", [*subtasks, step("new-shared")], subtasks)
            returned = next(item for item in board("returns")["items"] if item["id"] == returns_id)
            listing, = board("listings")["items"]
            self.assertEqual(returned["data"]["status"], "passed")
            self.assertEqual(listing["data"]["status"], "error")
            self.assertEqual(json.loads(returned["data"]["subtasks"]), [{**subtasks[0], "done": True}, step("returns-only"), step("new-shared")])
            self.assertEqual(json.loads(listing["data"]["subtasks"]), [*subtasks, step("new-shared")])
            self.assertEqual(len(self.items(PARENT)), 1)

            audit.delete_item(PARENT, parent["id"], USER)
            self.assertEqual([item["id"] for item in board("returns")["items"]], [local["id"]])
            self.assertEqual(board("listings")["items"], [])

        with patch.object(health, "check_section_access", return_value=False):
            with self.assertRaises(HTTPException) as error:
                health.health_subtasks("returns", USER)
            self.assertEqual(error.exception.status_code, 403)

    def test_shared_board_groups_keep_child_card_placements_independent(self):
        group = audit.create_board_group(PARENT, audit.BoardGroupIn(name="Needs follow-up", color="#2563EB"), USER)
        self.assertEqual(audit.list_items(CHILD, USER)["board_groups"], [group])
        with self.assertRaises(HTTPException) as duplicate:
            audit.create_board_group(PARENT, audit.BoardGroupIn(name="needs follow-up"), USER)
        self.assertEqual(duplicate.exception.status_code, 409)
        child_group = audit.create_board_group(CHILD, audit.BoardGroupIn(name="Child group"), USER)
        self.assertEqual(audit.board_groups(PARENT), [group])
        self.assertEqual(audit.board_groups(CHILD), [group, child_group])
        with self.assertRaises(HTTPException):
            self.create(PARENT, "Invalid placement", board_group="group-999")

        parent = self.create(PARENT, "Shared check", board_group=group["key"])
        first, = self.items(CHILD)
        returns_key = audit.HEALTH_AUDIT_KEYS["returns"]
        inherited, = audit.health_audit_items(returns_key)
        self.assertEqual(first["data"]["board_group"], group["key"])
        self.assertEqual(inherited["data"]["board_group"], group["key"])
        with patch.object(health, "check_section_access", return_value=True):
            local = health.add_health_item("returns", health.ManualIn(column=f"audit:{group['key']}",
                                                                     title="Local check", audit_group=group["key"]), USER)
        self.save(CHILD, first, "status", "open")
        self.save(PARENT, parent, "status", "warning")
        self.assertEqual(self.items(CHILD)[0]["data"]["status"], "open")
        self.assertEqual(self.items(CHILD)[0]["data"]["board_group"], "")
        local_after, updated = audit.health_audit_items(returns_key)
        self.assertEqual(updated["id"], inherited["id"])
        self.assertEqual(updated["data"]["status"], "warning")
        self.assertEqual(updated["data"]["board_group"], "")
        self.assertEqual(local_after["id"], local["id"])
        self.assertEqual(local_after["data"]["board_group"], group["key"])
        self.assertEqual(len(self.items(PARENT)), 1)

    def test_interactive_checks_stack_in_front_of_existing_checks_on_each_board(self):
        imports = [{"code": "MC-001", "check": "Sheet first"}, {"code": "MC-002", "check": "Sheet second"}]
        with self.db() as conn:
            audit.apply_sync(conn, PARENT, imports, "Sheet")
        self.create(PARENT, "First new check", code="MC-003")
        self.create(CHILD, "Google Health local check")
        returns_key = audit.HEALTH_AUDIT_KEYS["returns"]
        self.create(returns_key, "Returns local check")
        self.create(PARENT, "Newest shared check", code="MC-004")
        audit.ensure_audit_schema()

        parent_order = ["Newest shared check", "First new check", "Sheet first", "Sheet second"]
        self.assertEqual([item["data"]["check"] for item in self.items(PARENT)], parent_order)
        self.assertEqual([item["data"]["check"] for item in self.items(CHILD)],
                         [parent_order[0], "Google Health local check", *parent_order[1:]])
        returned = audit.health_audit_items(returns_key)
        self.assertEqual([item["data"]["check"] for item in returned], [parent_order[0], "Returns local check", *parent_order[1:]])
        self.assertEqual([item["position"] for item in returned], [-3, -2, -1, 0, 1])

    def test_manual_health_cards_save_newest_first_when_created_at_matches(self):
        with (patch.object(health, "check_section_access", return_value=True),
              patch.object(health.item_subtasks, "get_db", self.db)):
            first = health.add_health_item("returns", health.ManualIn(column="review", title="First local card"), USER)
            newest = health.add_health_item("returns", health.ManualIn(column="review", title="Newest local card"), USER)
            with self.db() as conn:
                conn.execute("UPDATE item_manual SET created_at = '2026-11-24 00:00:00'")
            self.assertEqual([item["id"] for item in health.item_subtasks.read_manual("ops_health:returns")],
                             [newest["id"], first["id"]])

    def test_health_groups_belong_only_to_their_own_board(self):
        root = audit.create_board_group(PARENT, audit.BoardGroupIn(name="Parent group"), USER)
        with patch.object(health, "check_section_access", return_value=True), patch.object(health, "enforce_dashboard_feature"):
            for page, (kind, _section) in health.SUBTASK_PAGES.items():
                local = health.create_health_board_group(page, audit.BoardGroupIn(name="Local group"), USER)
                key = audit.HEALTH_AUDIT_KEYS[kind]
                self.assertEqual(audit.board_groups(key), [root, local])
                saved = health.add_health_item(page, health.ManualIn(column=f"audit:{local['key']}",
                                                                     title="Local check", audit_group=local["key"]), USER)
                self.assertEqual(saved["data"]["board_group"], local["key"])
                for foreign_key in (PARENT, CHILD):
                    self.assertEqual(audit.board_groups(foreign_key), [root])
                    with self.assertRaises(HTTPException):
                        self.create(foreign_key, "Assign to another dashboard", board_group=local["key"])
        with patch.object(health, "check_section_access", return_value=False):
            with self.assertRaises(HTTPException) as error:
                health.create_health_board_group("returns", audit.BoardGroupIn(name="Uneditable group"), USER)
            self.assertEqual(error.exception.status_code, 403)

    def test_group_migration_keeps_existing_groups_on_the_parent(self):
        with self.db() as conn:
            conn.execute("DROP TABLE audit_board_groups")
            conn.execute("CREATE TABLE audit_board_groups (id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL)")
            conn.execute("INSERT INTO audit_board_groups VALUES (7, 'Existing group', '#123456')")
        audit.ensure_audit_schema()
        group = {"key": "group-7", "label": "Existing group", "color": "#123456"}
        self.assertEqual(audit.board_groups(PARENT), [group])
        self.assertEqual(audit.board_groups(CHILD), [group])
        self.assertEqual(audit.board_groups(audit.HEALTH_AUDIT_KEYS["inventory"]), [group])

    def test_deleting_a_child_status_column_is_local_and_new_inherited_checks_still_arrive(self):
        parent = self.create(PARENT, "Shared error", status="error")
        returns_key = audit.HEALTH_AUDIT_KEYS["returns"]
        listings_key = audit.HEALTH_AUDIT_KEYS["listings"]
        local = self.create(returns_key, "Returns error", status="error")
        warning = self.create(returns_key, "Returns warning", status="warning")
        with patch.object(health, "check_section_access", return_value=True):
            with self.assertRaises(HTTPException) as error:
                health.delete_health_board_column("returns", "returns_errors", user=USER)
            self.assertEqual(error.exception.status_code, 404)
            deleted = health.delete_health_board_column("returns", "audit:error", user=USER)
        self.assertEqual(deleted, {"deleted": 2})
        self.assertEqual(audit.hidden_board_columns(returns_key), {"error": ""})
        self.assertEqual(audit.hidden_board_columns(listings_key), {})
        self.assertEqual([row["id"] for row in audit.health_audit_items(returns_key)], [warning["id"]])
        self.assertEqual(self.items(PARENT), [parent])
        self.assertEqual(audit.health_audit_items(listings_key)[0]["data"]["check"], "Shared error")
        with self.assertRaises(HTTPException):
            self.save(returns_key, local, "status", "passed")
        audit.ensure_audit_schema()
        self.assertEqual([row["id"] for row in audit.health_audit_items(returns_key)], [warning["id"]])
        self.create(PARENT, "New shared error", status="error")
        self.assertEqual({row["data"]["check"] for row in audit.health_audit_items(returns_key)}, {"New shared error", "Returns warning"})

    def test_deleting_source_cards_is_persistent_and_scoped_to_the_health_page(self):
        source = {"columns": [{"cards": [{"id": "return-1", "key": "return:1/2"}, {"id": "legacy-id"}]}]}
        parent = self.create(PARENT, "Shared warning", status="warning")
        with (
            patch.object(health, "check_section_access", return_value=True) as access,
            patch.object(health, "health_page", return_value=source),
            patch.object(health.item_subtasks, "get_db", self.db),
            patch.object(health.item_subtasks, "read_all", return_value={}),
            patch.object(health.item_subtasks, "read_manual", return_value=[]),
        ):
            for key in ("return:1/2", "return:1/2", "legacy-id"):
                self.assertEqual(health.delete_health_native_item("returns", key, USER), {"ok": True})
            self.assertCountEqual(health.health_subtasks("returns", USER)["hidden_item_keys"], ["return:1/2", "legacy-id"])
            self.assertEqual(health.health_subtasks("listings", USER)["hidden_item_keys"], [])
            self.assertEqual(health.health_subtasks("returns", USER)["audit_template"]["items"][0]["data"]["check"], "Shared warning")
            with self.assertRaises(HTTPException) as error:
                health.delete_health_native_item("returns", "return-1", USER)
            self.assertEqual(error.exception.status_code, 404)
            for key in ("issue:sync-1", "check:sync"):
                self.assertEqual(health.delete_health_native_item("product-sync", key, USER), {"ok": True})
            self.assertCountEqual(health.health_subtasks("product-sync", USER)["hidden_item_keys"], ["issue:sync-1", "check:sync"])
            access.return_value = False
            with self.assertRaises(HTTPException) as error:
                health.delete_health_native_item("listings", "return:1/2", USER)
            self.assertEqual(error.exception.status_code, 403)
        self.assertEqual(self.items(PARENT), [parent])

    def test_deleting_columns_archives_only_owned_groups_and_keeps_child_only_checks(self):
        shared = audit.create_board_group(PARENT, audit.BoardGroupIn(name="Shared group"), USER)
        parent = self.create(PARENT, "Shared check", board_group=shared["key"])
        returns_key = audit.HEALTH_AUDIT_KEYS["returns"]
        private = audit.create_board_group(returns_key, audit.BoardGroupIn(name="Local group"), USER)
        self.create(returns_key, "Local group check", board_group=private["key"])
        self.assertEqual(audit.delete_board_column(returns_key, private["key"], USER), {"deleted": 1})
        self.assertEqual(audit.board_groups(returns_key), [shared])
        self.assertEqual(self.items(PARENT), [parent])

        own = self.create(returns_key, "Child check in shared group", board_group=shared["key"], status="warning")
        audit.delete_board_column(CHILD, shared["key"], USER)
        self.assertEqual(audit.hidden_board_columns(CHILD), {shared["key"]: ""})
        self.assertEqual(audit.board_groups(PARENT), [shared])
        self.assertEqual(self.items(CHILD), [])
        self.assertEqual(audit.delete_audit_board_column(PARENT, shared["key"], user=USER), {"deleted": 1})
        self.assertEqual(audit.board_groups(returns_key), [])
        surviving, = audit.health_audit_items(returns_key)
        self.assertEqual(surviving["id"], own["id"])
        self.assertEqual(surviving["data"]["status"], "warning")
        self.assertNotIn("board_group", surviving["data"])
