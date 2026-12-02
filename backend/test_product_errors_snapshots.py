"""Listing snapshots load on cache misses without blocking or retry storms."""
import asyncio
import importlib.util
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("snapshot_regression", Path(__file__).parent / "services/product_errors_snapshots.py")
module = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {"config": SimpleNamespace(settings=SimpleNamespace(DB_PATH=str(Path(tempfile.gettempdir()) / "snapshot-test.db")))}):
    spec.loader.exec_module(module)


class SnapshotTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.test_root = Path(__file__).resolve().parents[1] / "outputs/bugs-119-121/snapshots"
        self.test_root.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=self.test_root)
        self.cache = module.ProductErrorsSnapshots(Path(self.directory.name))

    async def asyncTearDown(self):
        self.cache._pool.shutdown(wait=True)
        self.assertTrue(Path(self.directory.name).resolve().is_relative_to(self.test_root.resolve()))
        self.directory.cleanup()

    async def test_cold_reads_start_one_background_load_and_warm_reads_use_cache(self):
        started, release = threading.Event(), threading.Event()
        calls = []

        def load():
            calls.append(1)
            started.set()
            if not release.wait(5):
                raise TimeoutError("Test loader was not released")
            return {"vendors": ["Fixture"]}

        try:
            result = await self.cache.read("cold", load)
            self.assertIsNone(result["data"])
            self.assertTrue(result["snapshot"]["refreshing"])
            self.assertTrue(await asyncio.to_thread(started.wait, 1))
            duplicates = await asyncio.gather(*(self.cache.read("cold", load) for _ in range(5)))
            self.assertTrue(all(item["snapshot"]["refreshing"] for item in duplicates))
            self.assertEqual(len(calls), 1)
        finally:
            release.set()
        result = await self.cache.read("cold", load, wait=True)
        self.assertEqual(result["data"], {"vendors": ["Fixture"]})
        calls_before = len(calls)
        result = await self.cache.read("cold", load)
        self.assertFalse(result["snapshot"]["refreshing"])
        self.assertEqual(len(calls), calls_before)

    async def test_stale_data_is_served_while_a_revision_refresh_runs(self):
        await self.cache.read("revision", lambda: {"value": 1}, revision=[1], wait=True)
        release = threading.Event()

        def load():
            if not release.wait(5):
                raise TimeoutError("Test loader was not released")
            return {"value": 2}

        try:
            result = await self.cache.read("revision", load, revision=[2])
            self.assertEqual(result["data"], {"value": 1})
            self.assertTrue(result["snapshot"]["stale"])
            self.assertTrue(result["snapshot"]["refreshing"])
        finally:
            release.set()
        result = await self.cache.read("revision", load, revision=[2], wait=True)
        self.assertEqual(result["data"], {"value": 2})

    async def test_failures_keep_last_values_and_back_off_until_explicit_retry(self):
        await self.cache.read("failure", lambda: {"value": 1}, wait=True)
        calls = []

        def fail():
            calls.append(1)
            raise RuntimeError("Fixture source is unavailable")

        failed = await self.cache.read("failure", fail, ttl=0, wait=True)
        self.assertEqual(failed["data"], {"value": 1})
        self.assertTrue(failed["snapshot"]["error"])
        for _ in range(3):
            result = await self.cache.read("failure", fail, ttl=0)
            self.assertEqual(result["data"], {"value": 1})
            self.assertFalse(result["snapshot"]["refreshing"])
        self.assertEqual(len(calls), 1)
        recovered = await self.cache.read("failure", lambda: {"value": 2}, wait=True)
        self.assertEqual(recovered["data"], {"value": 2})
        self.assertIsNone(recovered["snapshot"]["error"])


if __name__ == "__main__":
    unittest.main()
