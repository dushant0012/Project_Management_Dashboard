"""Scheduled ingest: the 15-minute check, and the extra check shortly after every server start.
Throwaway in-memory database; Shopify is never contacted.

Run from backend/:  python -m unittest test_pick_desk_runtime -v
"""
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from apscheduler.schedulers.background import BackgroundScheduler

from services.pick_desk import backstop, ingest_admin, repo, runtime
from services.pick_desk.schema import ensure_pick_desk_schema

T0 = datetime(2026, 11, 21, 10, 0, tzinfo=timezone.utc)
STORES = ("tdo", "wdo", "kos", "ia")


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:", isolation_level=None, check_same_thread=False)
        self.addCleanup(self.conn.close)
        ensure_pick_desk_schema(self.conn)
        conn = self.conn

        @contextmanager
        def db(write=False):
            if write:
                with repo.transaction(conn):
                    yield conn
            else:
                yield conn

        self.db = db
        self.calls = []

    def fetch(self, store, since):
        self.calls.append(store)
        return []

    def enable(self, *stores):
        with repo.transaction(self.conn):
            for s in stores:
                ingest_admin.set_enabled(self.conn, s, True, actor="user:9", now=T0 - timedelta(hours=1))

    def runs(self, store=None):
        sql = "SELECT COUNT(*) FROM pick_desk_backstop_runs" + (" WHERE store = ?" if store else "")
        return self.conn.execute(sql, (store,) if store else ()).fetchone()[0]


class Schedule(unittest.TestCase):
    def test_the_real_scheduler_gets_the_queue_sweep_the_15_minute_check_and_a_start_up_check(self):
        sched = BackgroundScheduler()
        before = datetime.now(timezone.utc)
        runtime.schedule(sched)
        jobs = {j.id: j for j in sched.get_jobs()}
        self.assertEqual(set(jobs), {"pick_desk_queue", "pick_desk_backstop", "pick_desk_backstop_start"})
        self.assertEqual(jobs["pick_desk_queue"].trigger.interval, timedelta(seconds=60))
        self.assertEqual(jobs["pick_desk_backstop"].trigger.interval, timedelta(minutes=15))
        start = jobs["pick_desk_backstop_start"]
        self.assertEqual(type(start.trigger).__name__, "DateTrigger")
        delay = start.trigger.run_date - before
        self.assertTrue(timedelta(seconds=10) <= delay <= timedelta(seconds=40), delay)   # about 20 s after start
        self.assertEqual(start.func, runtime.backstop_on_start)
        self.assertEqual(jobs["pick_desk_backstop"].func, runtime.backstop_all)

    def test_registering_twice_does_not_double_the_jobs(self):
        sched = BackgroundScheduler()
        sched.start(paused=True)            # started but not running jobs: replace-existing only applies to a started scheduler
        try:
            runtime.schedule(sched)
            runtime.schedule(sched)
            self.assertEqual(sorted(j.id for j in sched.get_jobs()), ["pick_desk_backstop", "pick_desk_backstop_start", "pick_desk_queue"])
        finally:
            sched.shutdown(wait=False)

    def test_the_start_up_check_uses_a_gap_and_the_regular_check_does_not(self):
        with patch.object(backstop, "run_all", return_value=[]) as run_all:
            runtime.backstop_on_start()
            runtime.backstop_all()
        self.assertEqual(run_all.call_args_list[0].kwargs, {"min_gap": runtime.STARTUP_MIN_GAP})
        self.assertEqual(run_all.call_args_list[1].kwargs, {})
        self.assertEqual(runtime.STARTUP_MIN_GAP, timedelta(minutes=5))

    def test_a_failure_at_start_up_is_logged_and_does_not_raise(self):
        with patch.object(backstop, "run_all", side_effect=RuntimeError("down")):
            runtime.backstop_on_start()   # must not raise into the scheduler
            runtime.backstop_all()


class StartUpGap(Base):
    def test_a_store_checked_moments_ago_is_skipped_at_start_up(self):
        self.enable("tdo")
        first = backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0)
        self.assertIsNone(first.get("skipped"))
        again = backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0 + timedelta(minutes=2), min_gap=timedelta(minutes=5))
        self.assertEqual(again, {"store": "tdo", "skipped": "checked moments ago"})
        self.assertEqual((self.runs("tdo"), self.calls), (1, ["tdo"]))   # no second pass, no second Shopify call

    def test_a_store_not_checked_for_a_while_is_checked_at_start_up(self):
        self.enable("tdo")
        backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0)
        later = backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0 + timedelta(minutes=6), min_gap=timedelta(minutes=5))
        self.assertIsNone(later.get("skipped"))
        self.assertEqual((self.runs("tdo"), self.calls), (2, ["tdo", "tdo"]))

    def test_a_store_never_checked_is_checked_at_start_up(self):
        self.enable("kos")
        out = backstop.run_store("kos", db=self.db, fetch=self.fetch, now=T0, min_gap=timedelta(minutes=5))
        self.assertEqual((out.get("skipped"), out["error"], self.runs("kos")), (None, None, 1))

    def test_without_a_gap_the_regular_check_always_runs(self):
        self.enable("tdo")
        backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0)
        backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0 + timedelta(seconds=30))
        self.assertEqual(self.runs("tdo"), 2)

    def test_a_store_that_is_off_is_still_skipped(self):
        out = backstop.run_store("wdo", db=self.db, fetch=self.fetch, now=T0, min_gap=timedelta(minutes=5))
        self.assertEqual((out["skipped"], self.runs()), ("ingest is off", 0))

    def test_a_failed_recent_pass_also_holds_back_the_start_up_check(self):
        """During an outage, rapid restarts must not keep calling Shopify; the 15-minute check retries."""
        self.enable("tdo")
        def boom(store, since):
            raise RuntimeError("Shopify answered 503")
        backstop.run_store("tdo", db=self.db, fetch=boom, now=T0)
        again = backstop.run_store("tdo", db=self.db, fetch=self.fetch, now=T0 + timedelta(minutes=1), min_gap=timedelta(minutes=5))
        self.assertEqual(again["skipped"], "checked moments ago")

    def test_run_all_applies_the_gap_to_every_store_and_covers_all_four(self):
        self.enable(*STORES)
        first = {r["store"]: r for r in backstop.run_all(self.db, fetch=self.fetch, now=T0)}
        self.assertEqual(set(first), set(STORES))
        self.assertTrue(all(r.get("error") is None and not r.get("skipped") for r in first.values()))
        self.assertEqual(sorted(self.calls), sorted(STORES))
        second = backstop.run_all(self.db, fetch=self.fetch, now=T0 + timedelta(minutes=1), min_gap=timedelta(minutes=5))
        self.assertEqual({r["skipped"] for r in second}, {"checked moments ago"})
        self.assertEqual(len(self.calls), 4)
        third = backstop.run_all(self.db, fetch=self.fetch, now=T0 + timedelta(minutes=16), min_gap=timedelta(minutes=5))
        self.assertTrue(all(not r.get("skipped") for r in third))
        self.assertEqual(len(self.calls), 8)

    def test_one_store_failing_does_not_stop_the_others_at_start_up(self):
        self.enable(*STORES)
        def fetch(store, since):
            if store == "wdo":
                raise RuntimeError("boom")
            return []
        out = {r["store"]: r for r in backstop.run_all(self.db, fetch=fetch, now=T0, min_gap=timedelta(minutes=5))}
        self.assertIn("boom", out["wdo"]["error"])
        self.assertTrue(all(out[s].get("error") is None for s in ("tdo", "kos", "ia")))


if __name__ == "__main__":
    unittest.main()
