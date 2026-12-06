"""Starter tasks: each dashboard-team task lives on one page, and comes in once."""
import unittest
from unittest import mock

from v2 import starter_tasks as st


class StarterTasksTest(unittest.TestCase):
    def test_email_gets_its_klaviyo_tasks(self):
        ids = {t["id"] for t in st.for_page("email-marketing")}
        self.assertEqual(ids, {"t01", "t16", "t17", "email-c7"})

    def test_no_task_on_two_pages(self):
        email = {t["id"] for t in st.for_page("email-marketing")}
        template = {t["id"] for t in st.for_page("board")}
        self.assertFalse(email & template)
        self.assertGreater(len(template), 10)

    def test_missing_skips_ones_already_in(self):
        with mock.patch.object(st, "_made", return_value={(st.style_for("email-marketing").lower(), "replace the klaviyo key that fails")}):
            missing = {t["id"] for t in st.status("email-marketing")["missing"]}
        self.assertEqual(missing, {"t16", "t17", "email-c7"})

    def test_a_dashboard_task_hangs_off_its_dashboard(self):
        tasks = {t["id"]: t for t in st.for_page("board")}
        self.assertEqual(st.style_of("board", tasks["seo-1"]), "Audit: board:seo")
        self.assertEqual(st.style_of("board", tasks["gen-backup"]), "Audit: board:page")
        self.assertTrue(all(t["row"] or t["area"] for t in tasks.values()))

    def test_steps_are_subtasks(self):
        import json
        steps = json.loads(st._steps(["One", "Two"]))
        self.assertEqual([s["text"] for s in steps], ["One", "Two"])
        self.assertTrue(all(s["status"] == "Open" and s["doer"] == "human" for s in steps))


if __name__ == "__main__":
    unittest.main()
