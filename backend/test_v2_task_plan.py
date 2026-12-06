"""The end-of-day report, written from what the subtasks recorded."""
import unittest
from datetime import datetime, timezone

from v2 import task_plan as tp


class DayReportTest(unittest.TestCase):
    def setUp(self):
        self.day = datetime.now(timezone.utc).date().isoformat()

    def test_adds_up_time_steps_and_people(self):
        tasks = [{"id": 1, "title": "T", "steps": [
            {"text": "a", "status": "Done", "planned_minutes": 30, "actual_minutes": 25, "assignee": "Shweta",
             "reports": [{"at": f"{self.day}T09:00:00+00:00"}]},
            {"text": "b", "status": "Stuck", "planned_minutes": 20, "actual_minutes": 15, "doer": "bot",
             "roadblock": {"reason": "vendor quiet", "opened_at": f"{self.day}T08:00:00+00:00"}},
        ]}]
        out = tp.day_report("p", tasks)
        self.assertEqual(out["steps"], {"done": 1, "total": 2})
        self.assertEqual(out["time"], {"planned_minutes": 50, "actual_minutes": 40})
        self.assertEqual(len(out["roadblocks"]), 1)
        self.assertEqual({p["who"] for p in out["people"]}, {"Shweta", "Bot"})
        self.assertEqual(next(p for p in out["people"] if p["who"] == "Shweta")["reports"], 1)

    def test_signoffs_say_who_is_waited_on(self):
        tasks = [{"id": 2, "title": "T", "steps": [
            {"text": "needs a yes", "signoffs": [{"who": "Farzan", "decision": "waiting", "at": ""}]},
            {"text": "answered", "signoffs": [{"who": "Shweta", "decision": "need_info", "comment": "which account?", "at": f"{self.day}T10:00:00+00:00"}]},
        ]}]
        out = tp.day_report("p", tasks)
        self.assertEqual(out["waiting_for_approval"], [{"task": 2, "title": "T", "step": "needs a yes", "who": ["Farzan"]}])
        self.assertEqual(out["answered_today"][0]["decision"], "need_info")
        self.assertEqual(out["answered_today"][0]["step"], "answered")

    def test_nothing_recorded_is_an_empty_day(self):
        out = tp.day_report("p", [])
        self.assertEqual(out["steps"], {"done": 0, "total": 0})
        self.assertEqual(out["waiting_for_approval"], [])


if __name__ == "__main__":
    unittest.main()
