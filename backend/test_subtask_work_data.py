"""Subtasks collect work data: time, who does it, flags, roadblocks and reports."""
import unittest

from services.work_item_ops import OpError, apply_step_op, now_iso


def steps():
    return [{"id": "s1", "text": "Pick 6 styles", "done": False, "status": "Open"}]


class SubtaskWorkDataTest(unittest.TestCase):
    def test_time_doer_flags(self):
        st = steps()
        ev = apply_step_op(st, {"op": "update", "path": ["s1"], "value": {"planned_minutes": 20, "actual_minutes": 25, "doer": "human", "approver": "Farzan", "flags": ["Urgent", "Urgent", "Needs review"], "where_url": "https://admin.shopify.com/x"}})
        s = st[0]
        self.assertEqual((s["planned_minutes"], s["actual_minutes"], s["doer"], s["flags"]), (20, 25, "human", ["Urgent", "Needs review"]))
        self.assertTrue(any("flagged" in e for e in ev))

    def test_roadblock_open_then_solved(self):
        st = steps()
        ev = apply_step_op(st, {"op": "update", "path": ["s1"], "value": {"status": "Stuck", "roadblock": {"reason": "Vendor photos missing", "waiting_on": "Vendor"}}})
        self.assertTrue(st[0]["roadblock"]["opened_at"])
        self.assertTrue(any("roadblock" in e for e in ev))
        block = {**st[0]["roadblock"], "resolved_at": now_iso(), "minutes_lost": 40}
        ev = apply_step_op(st, {"op": "update", "path": ["s1"], "value": {"roadblock": block}})
        self.assertTrue(any("solved" in e for e in ev))

    def test_reports(self):
        st = steps()
        ev = apply_step_op(st, {"op": "update", "path": ["s1"], "value": {"reports": [{"text": "Picked 6 from Bariano", "qty": 6, "minutes": 25, "proof": "https://docs.google.com/x"}]}})
        self.assertEqual(st[0]["reports"][0]["qty"], 6)
        self.assertTrue(st[0]["reports"][0]["id"])
        self.assertTrue(any("reported" in e for e in ev))

    def test_bad_values_refused(self):
        for value in ({"doer": "robot"}, {"planned_minutes": -5}, {"where_url": "javascript:alert(1)"}, {"reports": [{"text": ""}]}, {"mystery": 1}):
            with self.assertRaises(OpError):
                apply_step_op(steps(), {"op": "update", "path": ["s1"], "value": value})


if __name__ == "__main__":
    unittest.main()
