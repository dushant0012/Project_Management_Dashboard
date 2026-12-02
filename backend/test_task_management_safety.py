"""Task Management safety fixes: run from backend/ with `python -m unittest test_task_management_safety`.
Uses a throwaway temp database, never app.db."""
import os
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

_tmp = tempfile.mkdtemp()
os.environ["DB_PATH"] = os.path.join(_tmp, "test.db")

from fastapi import HTTPException  # noqa: E402
from config import settings  # noqa: E402
settings.DB_PATH = os.environ["DB_PATH"]
import database  # noqa: E402
with sqlite3.connect(settings.DB_PATH) as _c:  # only the tables these routes touch
    _c.execute("""CREATE TABLE IF NOT EXISTS recycle_bin (id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL, label TEXT NOT NULL, surface TEXT, payload TEXT NOT NULL, actor_id INTEGER, actor_name TEXT,
        actor_email TEXT, actor_role TEXT, deleted_at TEXT DEFAULT (datetime('now')), restored_at TEXT, restored_by TEXT)""")
from routes import task_management_routes as tm  # noqa: E402
from routes import recycle_bin  # noqa: E402

USER = {"id": 1, "name": "Tester", "role": "admin"}


def db():
    conn = sqlite3.connect(settings.DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


class TaskManagementSafety(unittest.TestCase):
    def setUp(self):
        tm._ensure_schema()
        with db() as c:
            for t in ("task_management_lists", "designer_pipeline_items", "recycle_bin", "task_management_item_meta"):
                c.execute(f"DELETE FROM {t}")
            c.executemany("INSERT INTO task_management_lists (id, title, position) VALUES (?, ?, ?)",
                          [("a", "TODO", 0), ("b", "Ads", 1), ("c", "DONE", 2)])
            c.execute("INSERT INTO designer_pipeline_items (id, connection_key, image_label, board_list, manual_status) VALUES (7, 'k', 'Task 7', 'Ads', 'Open')")

    def titles(self):
        with db() as c:
            return [r["title"] for r in c.execute("SELECT title FROM task_management_lists ORDER BY position")]

    # 1. An out-of-date page saving lists keeps the list it didn't know about.
    def test_stale_save_keeps_unknown_lists(self):
        with db() as c:
            c.execute("INSERT INTO task_management_lists (id, title, position) VALUES ('new', 'Urgent', 3)")
        stale = [tm.BoardListModel(id=i, title=t) for i, t in (("c", "DONE"), ("a", "TODO"), ("b", "Ads"))]
        tm.save_board_lists(stale, USER)
        self.assertEqual(self.titles(), ["DONE", "TODO", "Ads", "Urgent"])

    # 2. Rename / delete refuse when two lists share a name ignoring case.
    def test_rename_and_delete_refuse_ambiguous_names(self):
        with db() as c:
            c.execute("INSERT INTO task_management_lists (id, title, position) VALUES ('d', 'ads', 3)")
        with self.assertRaises(HTTPException) as e:
            tm.rename_board_list(tm.RenameListRequest(oldTitle="Ads", newTitle="Promo"), USER)
        self.assertEqual(e.exception.status_code, 409)
        with self.assertRaises(HTTPException):
            tm.delete_board_list("b", USER)
        self.assertIn("Ads", self.titles())
        with db() as c:
            self.assertEqual(c.execute("SELECT board_list FROM designer_pipeline_items WHERE id = 7").fetchone()[0], "Ads")

    def test_rename_refuses_existing_name_and_works_otherwise(self):
        with self.assertRaises(HTTPException):
            tm.rename_board_list(tm.RenameListRequest(oldTitle="Ads", newTitle="done"), USER)
        tm.rename_board_list(tm.RenameListRequest(oldTitle="Ads", newTitle="Promo"), USER)
        with db() as c:
            self.assertEqual(c.execute("SELECT board_list FROM designer_pipeline_items WHERE id = 7").fetchone()[0], "Promo")

    # 3. Status and board column save together: a failure after the status leaves both unchanged.
    def test_board_status_is_all_or_nothing(self):
        def fake_update(item_id, req, user):
            with database.get_db(write=True) as c:
                c.execute("UPDATE designer_pipeline_items SET manual_status = ? WHERE id = ?", (req.status, item_id))
        with patch.object(tm.pipeline, "update_item_meta", fake_update), \
             patch.object(tm, "_fetch_row", side_effect=RuntimeError("boom")):
            with self.assertRaises(RuntimeError):
                tm.set_task_board_status(7, tm.TaskBoardStatusIn(status_id="qa", status="Working on it"), USER)
        with db() as c:
            self.assertEqual(c.execute("SELECT manual_status FROM designer_pipeline_items WHERE id = 7").fetchone()[0], "Open")
            self.assertIsNone(c.execute("SELECT status_id FROM task_management_item_meta WHERE item_id = 7").fetchone())

    # 4. No Recycle Bin copy, no delete; a failed delete leaves no stray bin row.
    def test_delete_needs_recycle_bin_copy(self):
        with patch.object(recycle_bin, "record_deletion", return_value=None):
            with self.assertRaises(HTTPException):
                tm.delete_task(7, USER)
        with patch.object(tm.pipeline, "delete_item", side_effect=RuntimeError("boom")):
            with self.assertRaises(RuntimeError):
                tm.delete_task(7, USER)
        with db() as c:
            self.assertTrue(c.execute("SELECT 1 FROM designer_pipeline_items WHERE id = 7").fetchone())
            self.assertEqual(c.execute("SELECT COUNT(*) FROM recycle_bin").fetchone()[0], 0)

    def test_delete_task_happy_path(self):
        def fake_delete(item_id, user):
            with database.get_db(write=True) as c:
                c.execute("DELETE FROM designer_pipeline_items WHERE id = ?", (item_id,))
        with patch.object(tm.pipeline, "delete_item", fake_delete):
            tm.delete_task(7, USER)
        with db() as c:
            self.assertIsNone(c.execute("SELECT 1 FROM designer_pipeline_items WHERE id = 7").fetchone())
            self.assertEqual(c.execute("SELECT COUNT(*) FROM recycle_bin").fetchone()[0], 1)


    # A. Creating in a custom status: saved normally; if only the status save fails,
    # the task still exists once and the request succeeds (no retry -> no duplicate).
    def _fake_create(self, req, user):
        with database.get_db(write=True) as c:
            cur = c.execute("INSERT INTO designer_pipeline_items (connection_key, image_label, board_list) VALUES ('k', ?, ?)",
                            (req.label, req.board_list))
            return {"id": cur.lastrowid}

    def _new(self):
        return tm.NewTaskIn(connectionKey="k", label="QA job", board_list="Ads", status_id="qa")

    def test_create_in_status_saves_status(self):
        with patch.object(tm.pipeline, "create_item", self._fake_create):
            item = tm.create_task_in_status(self._new(), USER)
        self.assertNotIn("status_saved", item)
        with db() as c:
            self.assertEqual(c.execute("SELECT status_id FROM task_management_item_meta WHERE item_id = ?", (item["id"],)).fetchone()[0], "qa")

    def test_create_in_status_failure_does_not_invite_duplicates(self):
        def broken_get_db(*a, **k):
            raise sqlite3.OperationalError("database is locked")
        with patch.object(tm.pipeline, "create_item", self._fake_create), patch.object(tm, "get_db", broken_get_db), \
             self.assertLogs(tm.__name__, "ERROR"):
            item = tm.create_task_in_status(self._new(), USER)
        self.assertIs(item["status_saved"], False)
        with db() as c:
            self.assertEqual(c.execute("SELECT COUNT(*) FROM designer_pipeline_items WHERE image_label = 'QA job'").fetchone()[0], 1)


class TaskManagementCustomisation(unittest.TestCase):
    """Board priorities, task priority choice, next action and work reports (through the real API)."""
    def setUp(self):
        TaskManagementSafety.setUp(self)
        with db() as c:
            c.execute("DELETE FROM task_management_board_priorities")
            c.execute("DELETE FROM task_management_board_statuses")
            c.execute("DELETE FROM task_management_work_reports")
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import auth
        app = FastAPI()
        app.include_router(tm.router)
        self.user = dict(USER)
        app.dependency_overrides[auth.get_current_user] = lambda: self.user
        self.api = TestClient(app)
        self.base = "/api/task-management"

    def test_board_priorities_save_and_reach_the_board(self):
        prios = [{"id": "p1", "name": "Critical", "base": "Urgent", "color": "#E5484D", "icon": "Flame"},
                 {"id": "p2", "name": "Normal", "base": "Medium", "color": "#7B68EE"}]
        r = self.api.put(self.base + "/lists/b/priorities", json={"priorities": prios})
        self.assertEqual(r.status_code, 200, r.text)
        board = self.api.get(self.base + "/board", params={"connectionKey": "k"}).json()
        self.assertEqual([p["name"] for p in board["board_priorities"]["b"]], ["Critical", "Normal"])
        self.assertEqual(board["board_priorities"]["b"][0]["icon"], "Flame")

    def test_board_priorities_reject_bad_input(self):
        dup = [{"id": "p1", "name": "A", "base": "High"}, {"id": "p2", "name": "a", "base": "Low"}]
        self.assertEqual(self.api.put(self.base + "/lists/b/priorities", json={"priorities": dup}).status_code, 400)
        bad_base = [{"id": "p1", "name": "A", "base": "Whenever"}]
        self.assertEqual(self.api.put(self.base + "/lists/b/priorities", json={"priorities": bad_base}).status_code, 422)
        self.assertEqual(self.api.put(self.base + "/lists/nope/priorities", json={"priorities": []}).status_code, 404)

    def test_task_priority_choice_is_all_or_nothing(self):
        def fake_update(item_id, req, user):
            with database.get_db(write=True) as c:
                c.execute("UPDATE designer_pipeline_items SET priority = ? WHERE id = ?", (req.priority, item_id))
        with patch.object(tm.pipeline, "update_item_meta", fake_update):
            r = self.api.put(self.base + "/tasks/7/board-priority", json={"priority_id": "p1", "priority": "Urgent"})
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual((r.json()["task"]["priority"], r.json()["task"]["priority_id"]), ("Urgent", "p1"))
            with patch.object(tm, "_fetch_row", side_effect=RuntimeError("boom")), self.assertRaises(RuntimeError):
                self.api.put(self.base + "/tasks/7/board-priority", json={"priority_id": "p9", "priority": "Low"})
        with db() as c:
            self.assertEqual(c.execute("SELECT priority FROM designer_pipeline_items WHERE id = 7").fetchone()[0], "Urgent")
            self.assertEqual(c.execute("SELECT priority_id FROM task_management_item_meta WHERE item_id = 7").fetchone()[0], "p1")

    def test_priority_with_no_level(self):
        r = self.api.put(self.base + "/lists/b/priorities", json={"priorities": [{"id": "w", "name": "Waiting on vendor"}]})
        self.assertEqual(r.status_code, 200, r.text)
        def fake_update(item_id, req, user):
            with database.get_db(write=True) as c:
                c.execute("UPDATE designer_pipeline_items SET priority = ? WHERE id = ?", (req.priority, item_id))
        with patch.object(tm.pipeline, "update_item_meta", fake_update):
            r = self.api.put(self.base + "/tasks/7/board-priority", json={"priority_id": "w", "priority": ""})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["task"]["priority"], r.json()["task"]["priority_id"]), ("", "w"))

    def test_next_action_set_and_clear(self):
        r = self.api.patch(self.base + "/tasks/7", json={"next_action": "  Call   vendor  "})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["task"]["next_action"], "Call vendor")
        self.assertIn("set the next action", r.json()["events"][0]["body"])
        r = self.api.patch(self.base + "/tasks/7", json={"next_action": ""})
        self.assertIsNone(r.json()["task"]["next_action"])

    # Owner's Loom (23 Nov): a new board has no columns; any set of columns saves; defaults come back on request.
    def test_new_board_starts_empty_and_columns_are_free(self):
        lists = [{"id": i, "title": t} for i, t in (("a", "TODO"), ("b", "Ads"), ("c", "DONE"), ("fresh", "Merch"))]
        self.assertEqual(self.api.post(self.base + "/lists", json=lists).status_code, 200)
        statuses = lambda: self.api.get(self.base + "/board", params={"connectionKey": "k"}).json()["board_statuses"]
        self.assertEqual(statuses(), {"fresh": []})  # only the new board; old ones keep the default columns
        one = [{"id": "s1", "name": "Saved skills", "group": "active", "color": "#4466FF"}]
        self.assertEqual(self.api.put(self.base + "/lists/fresh/statuses", json={"statuses": one}).status_code, 200)
        self.assertEqual([s["name"] for s in statuses()["fresh"]], ["Saved skills"])
        dup = one + [{"id": "s2", "name": "saved Skills", "group": "done", "color": "#00B884"}]
        self.assertEqual(self.api.put(self.base + "/lists/fresh/statuses", json={"statuses": dup}).status_code, 400)
        self.assertEqual(self.api.put(self.base + "/lists/fresh/statuses", json={"statuses": [], "defaults": True}).status_code, 200)
        self.assertNotIn("fresh", statuses())

    def test_overview_traffic_lights_and_notes(self):
        body = {"traffic_lights": [{"id": "l1", "text": "Photos ready", "color": "#00B884"}],
                "note_title": "  Farzan  ", "notes": [{"id": "n1", "title": "Vendor", "body": "Call on Monday"}]}
        r = self.api.patch(self.base + "/tasks/7", json=body)
        self.assertEqual(r.status_code, 200, r.text)
        task = r.json()["task"]
        self.assertEqual((task["traffic_lights"][0]["text"], task["note_title"], task["notes"][0]["body"]), ("Photos ready", "Farzan", "Call on Monday"))
        self.assertEqual({e["body"] for e in r.json()["events"]}, {"updated the traffic lights", "edited the notes"})
        self.assertEqual(self.api.patch(self.base + "/tasks/7", json=body).json()["events"], [])  # unchanged: no new lines
        nine = [{"id": f"l{i}", "text": "x", "color": "#00B884"} for i in range(9)]
        self.assertEqual(self.api.patch(self.base + "/tasks/7", json={"traffic_lights": nine}).status_code, 422)
        self.assertEqual(self.api.patch(self.base + "/tasks/7", json={"traffic_lights": [{"id": "l", "color": "red"}]}).status_code, 422)
        with patch.object(tm, "_can_edit", return_value=False):
            self.assertEqual(self.api.patch(self.base + "/tasks/7", json={"notes": []}).status_code, 403)

    def test_work_reports_add_list_and_who_can_delete(self):
        r = self.api.post(self.base + "/tasks/7/work-reports", json={"report_date": "2026-11-08", "work_done": "Called 12 customers", "quantity": 12, "proof_url": "https://x.y/z"})
        self.assertEqual(r.status_code, 200, r.text)
        rid = r.json()["id"]
        listed = self.api.get(self.base + "/tasks/7/work-reports").json()["reports"]
        self.assertEqual((listed[0]["quantity"], listed[0]["actor_name"], listed[0]["mine"]), (12, "Tester", True))
        self.user = {"id": 2, "name": "Other", "role": "admin"}  # passes the section gate; edit right switched off below
        with patch.object(tm, "_can_edit", return_value=False):
            self.assertEqual(self.api.delete(f"{self.base}/work-reports/{rid}").status_code, 403)
        self.user = dict(USER)
        self.assertEqual(self.api.delete(f"{self.base}/work-reports/{rid}").status_code, 200)
        self.assertEqual(self.api.get(self.base + "/tasks/7/work-reports").json()["reports"], [])

    def test_work_report_validation(self):
        url = self.base + "/tasks/7/work-reports"
        self.assertEqual(self.api.post(url, json={"report_date": "2026-02-30", "work_done": "x"}).status_code, 400)
        self.assertEqual(self.api.post(url, json={"report_date": "8 Nov", "work_done": "x"}).status_code, 422)
        self.assertEqual(self.api.post(url, json={"report_date": "2026-11-08", "work_done": "x", "proof_url": "javascript:alert(1)"}).status_code, 400)
        self.assertEqual(self.api.post(url, json={"report_date": "2026-11-08", "work_done": "   "}).status_code, 400)
        self.assertEqual(self.api.post(self.base + "/tasks/999/work-reports", json={"report_date": "2026-11-08", "work_done": "x"}).status_code, 404)


class TaskRulesRecycleBin(unittest.TestCase):
    """A deleted rule goes to the Recycle Bin and can be put back where it was."""
    def setUp(self):
        TaskManagementSafety.setUp(self)
        import json as _json
        with db() as c:
            c.execute("INSERT INTO task_management_item_meta (item_id, checklist) VALUES (7, ?)",
                      (_json.dumps([{"id": "r1", "text": "Check sizes", "done": True}, {"id": "r2", "text": "Check price", "done": False}]),))
            c.execute("UPDATE designer_pipeline_items SET subtasks = ? WHERE id = 7",
                      (_json.dumps([{"id": "s1", "text": "Sub", "done": False, "checklist": [{"id": "sr1", "text": "Sub rule", "done": False}]}]),))

    def _rules(self, step=False):
        import json as _json
        with db() as c:
            if step:
                return [r["text"] for r in _json.loads(c.execute("SELECT subtasks FROM designer_pipeline_items WHERE id = 7").fetchone()[0])[0]["checklist"]]
            return [r["text"] for r in _json.loads(c.execute("SELECT checklist FROM task_management_item_meta WHERE item_id = 7").fetchone()[0])]

    def _delete(self, op):
        def save(item_id, req, user):  # the pipeline's save of the subtasks column
            for column in ("subtasks", "task_assets", "task_approvals"):
                if getattr(req, column, None) is not None:
                    with database.get_db(write=True) as c:
                        c.execute(f"UPDATE designer_pipeline_items SET {column} = ? WHERE id = ?", (getattr(req, column), item_id))
        with patch.object(tm.pipeline, "update_item_meta", save):
            tm.apply_task_ops(7, tm.OpsIn(ops=[op]), USER)

    def test_deleted_rule_is_binned_and_restored_in_place(self):
        self._delete(tm.OpIn(target="checklist", op="delete", id="r1"))
        self.assertEqual(self._rules(), ["Check price"])
        with db() as c:
            bin_row = c.execute("SELECT id, entity_type, payload FROM recycle_bin").fetchone()
        self.assertEqual(bin_row["entity_type"], "pipeline_rule")
        import json as _json
        payload = _json.loads(bin_row["payload"])
        self.assertTrue(tm.can_restore("pipeline_rule", payload))
        tm.restore_deleted("pipeline_rule", payload, bin_id=bin_row["id"], restored_by="t")
        self.assertEqual(self._rules(), ["Check sizes", "Check price"])
        with self.assertRaises(HTTPException):  # twice is refused
            tm.restore_deleted("pipeline_rule", payload, bin_id=bin_row["id"], restored_by="t")

    def test_subtask_rule_is_binned_and_restored(self):
        self._delete(tm.OpIn(target="checklist", op="delete", id="sr1", step_path=["s1"]))
        self.assertEqual(self._rules(step=True), [])
        import json as _json
        with db() as c:
            row = c.execute("SELECT id, payload FROM recycle_bin").fetchone()
        tm.restore_deleted("pipeline_rule", _json.loads(row["payload"]), bin_id=row["id"], restored_by="t")
        self.assertEqual(self._rules(step=True), ["Sub rule"])

    def _bin_restore_last(self):
        import json as _json
        with db() as c:
            row = c.execute("SELECT id, entity_type, payload FROM recycle_bin ORDER BY id DESC").fetchone()
        payload = _json.loads(row["payload"])
        self.assertTrue(tm.can_restore(row["entity_type"], payload))
        tm.restore_deleted(row["entity_type"], payload, bin_id=row["id"], restored_by="t")
        return row["entity_type"]

    def _steps(self):
        import json as _json
        with db() as c:
            return _json.loads(c.execute("SELECT subtasks FROM designer_pipeline_items WHERE id = 7").fetchone()[0])

    def test_deleted_subtask_with_its_rules_comes_back(self):
        self._delete(tm.OpIn(target="steps", op="delete", path=["s1"]))
        self.assertEqual(self._steps(), [])
        self.assertEqual(self._bin_restore_last(), "pipeline_subtask")
        steps = self._steps()
        self.assertEqual((steps[0]["text"], steps[0]["checklist"][0]["text"]), ("Sub", "Sub rule"))

    def test_deleted_subtask_file_comes_back(self):
        import json as _json
        steps = self._steps()
        steps[0]["files"] = [{"id": "f1", "name": "Brief", "url": "https://x.y/b", "kind": "link"}]
        with db() as c:
            c.execute("UPDATE designer_pipeline_items SET subtasks = ? WHERE id = 7", (_json.dumps(steps),))
        self._delete(tm.OpIn(target="files", op="delete", id="f1", step_path=["s1"]))
        self.assertEqual(self._steps()[0].get("files"), [])
        self.assertEqual(self._bin_restore_last(), "pipeline_file")
        self.assertEqual(self._steps()[0]["files"][0]["name"], "Brief")

    def test_deleted_task_file_comes_back(self):
        import json as _json
        with db() as c:
            c.execute("UPDATE designer_pipeline_items SET task_assets = ? WHERE id = 7",
                      (_json.dumps({"source": [{"id": "a1", "name": "Sheet", "url": "https://x.y/s"}], "images": [], "videos": []}),))
        self._delete(tm.OpIn(target="files", op="delete", id="a1"))
        with db() as c:
            self.assertEqual(_json.loads(c.execute("SELECT task_assets FROM designer_pipeline_items WHERE id = 7").fetchone()[0])["source"], [])
        self.assertEqual(self._bin_restore_last(), "pipeline_file")
        with db() as c:
            self.assertEqual(_json.loads(c.execute("SELECT task_assets FROM designer_pipeline_items WHERE id = 7").fetchone()[0])["source"][0]["name"], "Sheet")

    def test_no_bin_copy_no_delete(self):
        with patch.object(recycle_bin, "record_deletion", return_value=None), self.assertRaises(HTTPException):
            self._delete(tm.OpIn(target="checklist", op="delete", id="r1"))
        self.assertEqual(self._rules(), ["Check sizes", "Check price"])


class TaskManagementSafetyOverHttp(TaskManagementSafety):
    """The same bugs through the real API routes (FastAPI routing, validation, status codes)."""
    def setUp(self):
        super().setUp()
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import auth
        app = FastAPI()
        app.include_router(tm.router)
        app.dependency_overrides[auth.get_current_user] = lambda: USER
        self.api = TestClient(app)
        self.base = "/api/task-management"

    def test_http_two_stale_tabs(self):
        # Tab A adds "Urgent"; tab B, loaded before that, reorders what it saw.
        seen_by_b = self.api.get(self.base + "/lists").json()
        a = self.api.post(self.base + "/lists", json=seen_by_b + [{"id": "new", "title": "Urgent"}])
        self.assertEqual(a.status_code, 200, a.text)
        b = self.api.post(self.base + "/lists", json=list(reversed(seen_by_b)))
        self.assertEqual(b.status_code, 200, b.text)
        self.assertEqual(self.titles(), ["DONE", "Ads", "TODO", "Urgent"])

    def test_http_rename_conflict_is_409_and_changes_nothing(self):
        r = self.api.put(self.base + "/lists/rename", json={"oldTitle": "Ads", "newTitle": "DONE"})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.titles(), ["TODO", "Ads", "DONE"])

    def test_http_delete_list_goes_to_recycle_bin(self):
        r = self.api.delete(self.base + "/lists/b")
        self.assertEqual(r.status_code, 200, r.text)
        with db() as c:
            self.assertEqual(c.execute("SELECT board_list FROM designer_pipeline_items WHERE id = 7").fetchone()[0], "TODO")
            self.assertEqual(c.execute("SELECT entity_type FROM recycle_bin").fetchone()[0], "pipeline_list")

    def test_http_delete_list_without_bin_copy_changes_nothing(self):
        with patch.object(recycle_bin, "record_deletion", return_value=None):
            r = self.api.delete(self.base + "/lists/b")
        self.assertEqual(r.status_code, 500)
        self.assertIn("Ads", self.titles())
        with db() as c:
            self.assertEqual(c.execute("SELECT board_list FROM designer_pipeline_items WHERE id = 7").fetchone()[0], "Ads")


class ModalTaskWiring(unittest.TestCase):
    """Real task routes and persistence; only the external Google transport is faked."""
    def setUp(self):
        import auth
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from services import sheets
        from unittest.mock import MagicMock

        TaskManagementSafety.setUp(self)
        with db() as conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY, user_id INTEGER, user_role TEXT, action TEXT, resource_type TEXT,
                resource_id TEXT, old_value TEXT, new_value TEXT, reason TEXT, ip_address TEXT, created_at TEXT)""")
        self.user = dict(USER)
        app = FastAPI()
        app.include_router(tm.router)
        app.include_router(tm.pipeline.router)
        app.dependency_overrides[auth.get_current_user] = lambda: self.user
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        self.headers = ["Note", "Assigned", "Task ID", "Style"]
        self.sheet_rows = []
        self.uncertain = False
        self.service = MagicMock()
        self.service.spreadsheets.return_value = self.service
        self.service.values.return_value = self.service
        self.service.get.side_effect = self.sheet_get
        self.service.append.side_effect = self.sheet_append
        self.service_patch = patch.object(sheets, "_get_service", return_value=self.service)
        self.service_patch.start()
        self.addCleanup(self.service_patch.stop)
        directory = patch.object(tm, "_user_names", return_value={1: "Tester"})
        directory.start()
        self.addCleanup(directory.stop)
        self.base = "/api/task-management"
        self.create_url = "/api/v1/designer/pipeline/items"

    def sheet_get(self, **kwargs):
        from unittest.mock import Mock
        value = {"values": [self.headers]} if "range" in kwargs else {
            "sheets": [{"properties": {"sheetId": settings.TASK_TRACKER_SHEET_GID, "title": "Task Sheet"}}]}
        return Mock(execute=Mock(return_value=value))

    def sheet_append(self, **kwargs):
        from unittest.mock import Mock
        def execute(**options):
            self.assertEqual(options.get("num_retries"), 0)
            self.assertEqual(kwargs["valueInputOption"], "RAW")
            self.sheet_rows.extend(kwargs["body"]["values"])
            if self.uncertain:
                raise TimeoutError("Response lost after append")
            return {"updates": {"updatedRange": f"'Task Sheet'!A{len(self.sheet_rows) + 1}:D{len(self.sheet_rows) + 1}"}}
        return Mock(execute=execute)

    def create(self, style="Ads: ad:123"):
        return self.api.post(self.create_url, json={"connectionKey": "k", "label": "Task: Video #1",
                             "style": style, "status": "Not Started", "board_list": "Ads", "note": "Keep this task note"})

    def sync(self, blank_style=False):
        import csv
        import io
        from types import SimpleNamespace
        stream = io.StringIO()
        writer = csv.writer(stream)
        writer.writerow(self.headers)
        for saved in self.sheet_rows:
            row = list(saved)
            if blank_style:
                row[self.headers.index("Style")] = ""
            writer.writerow(row)
        response = SimpleNamespace(status_code=200, headers={"content-type": "text/csv"}, text=stream.getvalue())
        with patch.object(tm.pipeline.requests, "get", return_value=response):
            result = self.api.post("/api/v1/designer/pipeline/sync-sheet", params={"connectionKey": "k"})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_credentials_retry_and_sheet_headers_use_the_existing_writer(self):
        from services import sheets
        with patch.object(sheets, "_get_service", side_effect=RuntimeError("No configured credentials")):
            failed = self.create()
        self.assertEqual(failed.status_code, 503, failed.text)
        self.assertIn("Google Sheets is not connected", failed.text)
        with db() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM designer_pipeline_items").fetchone()[0], 1)
        created = self.create()
        self.assertEqual(created.status_code, 200, created.text)
        self.assertTrue(created.json()["sheet_synced"])
        self.assertEqual(self.sheet_rows[0][self.headers.index("Style")], "Ads: ad:123")
        self.assertEqual(self.sheet_rows[0][self.headers.index("Note")], "Keep this task note")

    def test_every_record_type_keeps_its_task_link_after_sheet_sync(self):
        styles = ["Ads: campaign:123", "Ads: adset:123", "Ads: ad:123", "1232", "Custom Page: page:source:row"]
        ids = []
        for style in styles:
            response = self.create(style)
            self.assertEqual(response.status_code, 200, response.text)
            ids.append(response.json()["id"])
        task_ids = [row[self.headers.index("Task ID")] for row in self.sheet_rows]
        self.assertEqual(len(set(task_ids)), len(styles))
        self.sync()
        board = self.api.get(self.base + "/board", params={"connectionKey": "k"}).json()
        self.assertEqual({row["style"]: row["id"] for row in board["tasks"] if row["id"] in ids}, dict(zip(styles, ids)))
        self.sync(blank_style=True)
        for style, task_id in zip(styles, ids):
            detail = self.api.get(self.base + f"/tasks/{task_id}").json()
            if style.startswith(("Ads: ", "Custom Page: ")):
                self.assertEqual(detail["task"]["style"], style)

    def test_all_four_task_tabs_persist_on_the_same_task(self):
        response = self.create()
        self.assertEqual(response.status_code, 200, response.text)
        task_id = response.json()["id"]
        url = self.base + f"/tasks/{task_id}"
        ops = [
            {"target": "steps", "op": "add", "value": {"id": "s1", "text": "Review creative"}},
            {"target": "checklist", "op": "add", "value": {"id": "c1", "text": "Copy approved"}},
            {"target": "files", "op": "add", "kind": "source", "value": {"id": "f1", "url": "https://example.test/media-plan"}},
        ]
        saved = self.api.post(url + "/ops", json={"ops": ops})
        self.assertEqual(saved.status_code, 200, saved.text)
        comment = self.api.post(url + "/comments", json={"body": "Creative ready", "step_id": ""})
        self.assertEqual(comment.status_code, 200, comment.text)
        self.sync()
        loaded = self.api.get(url).json()
        self.assertEqual(loaded["steps"][0]["text"], "Review creative")
        self.assertEqual(loaded["checklist"][0]["text"], "Copy approved")
        self.assertEqual(loaded["files"]["source"][0]["url"], "https://example.test/media-plan")
        self.assertIn("Creative ready", [entry["body"] for entry in loaded["activity"]])

    def test_uncertain_sheet_delivery_reconciles_without_creating_a_second_task(self):
        self.uncertain = True
        created = self.create()
        self.assertEqual(created.status_code, 200, created.text)
        self.assertFalse(created.json()["sheet_synced"])
        task_id = created.json()["id"]
        result = self.sync()
        self.assertEqual(result["synced_new_count"], 0)
        with db() as conn:
            row = conn.execute("SELECT sheet_row_id, style FROM designer_pipeline_items WHERE id=?", (task_id,)).fetchone()
            self.assertEqual((row["sheet_row_id"], row["style"]), (2, "Ads: ad:123"))

    def test_other_sheet_writers_keep_the_record_link_and_note(self):
        from types import SimpleNamespace
        from routes.work_orders import _ensure_designer_pipeline_mirror_schema
        from services import task_management_mcp_tools as tools
        from services.viktor_assistant.handle_task_actions import _create_visible_task_sheet_item

        payload = {"task": {"id": 7, "style": "Ads: campaign:mcp", "assigned_user": "Tester"}}
        args = SimpleNamespace(description="Keep MCP note", request_id="modal-sheet-wiring")
        tools._sync_sheet(payload, args, self.user)
        self.assertTrue(payload["sheet_synced"])
        self.assertEqual(self.sheet_rows[0][self.headers.index("Note")], args.description)
        self.assertEqual(self.sheet_rows[0][self.headers.index("Style")], payload["task"]["style"])
        with db() as conn:
            self.assertEqual(conn.execute("SELECT sheet_task_id FROM designer_pipeline_items WHERE id=7").fetchone()[0], "T-MCP-7")
            _ensure_designer_pipeline_mirror_schema(conn)
            created = _create_visible_task_sheet_item(conn, {"title": "Assistant task", "assignee": {"name": "Tester"},
                                                       "style": "Ads: ad:assistant", "description": "Keep assistant note"}, self.user, {"id": None})
            self.assertNotIn("error", created)
            self.assertTrue(created["sheet_task_id"])
        self.assertEqual(self.sheet_rows[1][self.headers.index("Style")], "Ads: ad:assistant")
        self.assertEqual(self.sheet_rows[1][self.headers.index("Note")], "Keep assistant note")


if __name__ == "__main__":
    unittest.main()
