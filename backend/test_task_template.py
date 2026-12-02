"""Task Template: its board never reaches Task Management; the demo board is added once; the design publishes.
Run from backend/ with `python -m unittest test_task_template` (it points the app at its own temp database, never app.db)."""
import json
import os
import sqlite3
import tempfile
import unittest
from datetime import date
from unittest.mock import patch

os.environ["DB_PATH"] = os.path.join(tempfile.mkdtemp(), "test.db")
from fastapi import HTTPException  # noqa: E402
from pydantic import ValidationError  # noqa: E402
from config import settings  # noqa: E402
settings.DB_PATH = os.environ["DB_PATH"]
from routes import task_management_routes as tm  # noqa: E402
from routes import task_template_routes as tt  # noqa: E402
from services.task_template_demo import DEMO_MARK, with_demo  # noqa: E402

ADMIN = {"id": 1, "name": "Tester", "role": "admin"}
PEOPLE = ["Asha", "Ravi"]


def db():
    conn = sqlite3.connect(settings.DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def task_management_snapshot() -> dict:
    """Every row of every Task Management table."""
    with db() as c:
        tables = [r["name"] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'task_management_%' OR name = 'designer_pipeline_items')")]
        return {t: sorted(json.dumps(dict(r), sort_keys=True, default=str) for r in c.execute(f"SELECT * FROM {t}")) for t in tables}


def board(state=None, version=0):
    return tt.StateIn(state=state or {}, version=version)


class TaskTemplate(unittest.TestCase):
    def setUp(self):
        tm._ensure_schema()
        with db() as c:
            c.execute("DROP TABLE IF EXISTS task_template_state")
            c.execute("DROP TABLE IF EXISTS task_template_design")
            c.execute("DELETE FROM task_management_spaces")
            c.execute("DELETE FROM task_management_lists")
            c.execute("INSERT INTO task_management_spaces (id, title, color, position) VALUES ('s1', 'Webvory Team', '#111111', 0)")
            c.execute("INSERT INTO task_management_lists (id, title, position, space_id) VALUES ('l1', 'TheDressOutlet UK', 0, 's1')")
        tt._ready = False
        self.names = patch.object(tt, "settings_user_names", return_value=PEOPLE)
        self.names.start()

    def tearDown(self):
        self.names.stop()

    def saved(self) -> tuple[dict, int]:
        with db() as c:
            row = c.execute("SELECT state, version FROM task_template_state WHERE id = 1").fetchone()
        return json.loads(row["state"]), row["version"]

    def test_saving_the_template_never_touches_task_management(self):
        before = task_management_snapshot()
        tt._ensure()
        _, version = self.saved()
        state = {
            "spaces": [{"id": "ts1", "title": "Webvory Team", "color": "#7B68EE"}, {"id": "ts2", "title": "Brand new space"}],
            "lists": [{"id": "tb", "title": "TheDressOutlet UK", "space_id": "ts1"}, {"id": "tc", "title": "Launch", "space_id": "ts2"}],
            "boardStatuses": {"tb": [{"id": "c1", "name": "Risk", "group": "active", "color": "#FF0000"}]},
            "tasks": [{"task": {"id": 2001, "image_label": "New task", "board_list": "Launch"}, "steps": [], "checklist": []}],
        }
        tt.save_state(board(state, version), ADMIN)
        tt.save_state(board({**state, "tasks": []}, version + 1), ADMIN)  # and deleting it there
        self.assertEqual(task_management_snapshot(), before)
        self.assertEqual(self.saved(), ({**state, "tasks": []}, version + 2))

    def test_a_save_built_on_an_old_version_is_refused(self):
        tt._ensure()
        _, version = self.saved()
        tt.save_state(board({"spaces": []}, version), ADMIN)
        with self.assertRaises(HTTPException) as refused:
            tt.save_state(board({"spaces": ["stale"]}, version), ADMIN)
        self.assertEqual(refused.exception.status_code, 409)
        with patch.object(tt.tm, "_me", return_value={}):
            self.assertEqual(tt.get_state(version=version + 1, user=ADMIN), {"version": version + 1, "unchanged": True})
            self.assertEqual(tt.get_state(version=None, user=ADMIN)["state"], {"spaces": []})

    def test_an_empty_template_gets_the_demo_board_once(self):
        before = task_management_snapshot()
        tt._ensure()
        state, version = self.saved()
        self.assertEqual((len(state["tasks"]), version, state[DEMO_MARK]), (12, 1, True))
        self.assertEqual([item["title"] for item in state["lists"]], ["TODO", "Product Photos", "Ad Creatives", "Website Updates"])
        self.assertEqual({detail["task"]["assigned_user"] for detail in state["tasks"]}, {"Asha", "Ravi", None})
        self.assertEqual(len({detail["task"]["id"] for detail in state["tasks"]}), 12)
        # Emptied later: it stays empty (the demo is never added twice).
        tt.save_state(board({**state, "tasks": []}, version), ADMIN)
        tt._ready = False
        tt._ensure()
        self.assertEqual(self.saved()[0]["tasks"], [])
        self.assertEqual(task_management_snapshot(), before)

    def test_the_demo_keeps_what_is_already_there(self):
        old = {"spaces": [{"id": "x", "title": "Mine", "color": "#000000", "position": 0}], "lists": [{"id": "a", "title": "Product Photos", "position": 0}], "nextId": 1500}
        out = with_demo(old, [], date(2026, 11, 26))
        self.assertEqual([s["id"] for s in out["spaces"]], ["x", "demo-space"])
        self.assertIn("Product Photos (Demo)", [item["title"] for item in out["lists"]])
        self.assertEqual(out["tasks"][0]["task"]["board_list"], "Product Photos (Demo)")
        self.assertEqual((out["tasks"][0]["task"]["id"], out["nextId"]), (1500, 1512))
        self.assertIsNone(out["tasks"][0]["task"]["assigned_user"])

    def test_publishing_the_design(self):
        self.assertEqual(tt.get_design(ADMIN)["design"], {})
        published = tt.publish_design(tt.DesignIn(design={"accent": "teal", "rows": "compact", "edge": "column", "late": "strong", "done": "faded", "card": {"tags": False}}, version=0), ADMIN)
        self.assertEqual((published["version"], published["design"]["accent"], published["design"]["card"]["tags"]), (1, "teal", False))
        self.assertEqual((published["design"]["edge"], published["design"]["late"], published["design"]["done"]), ("column", "strong", "faded"))
        self.assertEqual(tt.get_design(ADMIN)["design"]["rows"], "compact")
        # The pop-up for everyone: tabs, overview parts, details, extras on cards.
        popup = tt.publish_design(tt.DesignIn(design={"tabs": [{"id": "overview", "place": "tab", "hidden": False}, {"id": "tree", "place": "overview", "hidden": False}],
                                                      "sections": {"files": False}, "fields": {"content-type": False}, "split": "stacked", "show": {"lights": True}}, version=1), ADMIN)["design"]
        self.assertEqual((popup["tabs"][1]["id"], popup["sections"]["files"], popup["fields"]["content-type"], popup["split"], popup["show"]["lights"]), ("tree", False, False, "stacked", True))
        tt.publish_design(tt.DesignIn(design={}, version=2), ADMIN)
        with self.assertRaises(ValidationError):
            tt.DesignIn(design={"tabs": [{"id": "evil"}]}, version=3)
        with self.assertRaises(HTTPException) as stale:
            tt.publish_design(tt.DesignIn(design={}, version=0), ADMIN)
        self.assertEqual(stale.exception.status_code, 409)
        # Only fixed choices: never a raw colour or CSS.
        for bad in ({"accent": "#FF0000"}, {"accent": "violet"}, {"accent": "red; background:url(x)"}, {"rows": "huge"}, {"late": "loud"}, {"font": "Comic Sans"}, {"card": {"logo": False}}):
            with self.assertRaises(ValidationError):
                tt.DesignIn(design=bad, version=1)

    def test_tab_views_and_blocks_you_write(self):
        block = {"id": "cshoot1", "title": "Shoot checklist", "kind": "steps", "text": "Check the sample\nUpload to Drive", "url": "", "color": "orange", "place": "tab"}
        link = {"id": "csop", "title": "SOP", "kind": "link", "text": "Open the SOP", "url": "https://docs.google.com/document/d/x", "place": "bottom"}
        design = tt.publish_design(tt.DesignIn(design={"views": {"steps": "board", "files": "cards", "activity": "comments", "order": "oldest"}, "custom": [block, link]}, version=0), ADMIN)["design"]
        self.assertEqual((design["views"]["steps"], design["views"]["files"], design["custom"][0]["title"], design["custom"][1]["url"]),
                         ("board", "cards", "Shoot checklist", "https://docs.google.com/document/d/x"))
        # Only web links, a name, fixed kinds, places and colours, and at most 8 blocks.
        for bad in ({**link, "url": "javascript:alert(1)"}, {**link, "url": "data:text/html,x"}, {**block, "title": ""}, {**block, "kind": "html"},
                    {**block, "place": "header"}, {**block, "color": "#FF0000"}, {**block, "id": "x y"}, {**block, "style": "color:red"}):
            with self.assertRaises(ValidationError):
                tt.DesignIn(design={"custom": [bad]}, version=1)
        with self.assertRaises(ValidationError):
            tt.DesignIn(design={"custom": [{**block, "id": f"c{n}"} for n in range(9)]}, version=1)
        with self.assertRaises(ValidationError):
            tt.DesignIn(design={"views": {"steps": "kanban"}}, version=1)


if __name__ == "__main__":
    unittest.main()
