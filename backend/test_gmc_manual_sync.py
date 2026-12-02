import sqlite3
import unittest
from contextlib import contextmanager
from unittest.mock import patch
from fastapi import HTTPException
from services import gmc_snapshot_sync as gmc


class ManualSyncTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(':memory:')
        self.conn.row_factory = sqlite3.Row
        @contextmanager
        def db(**kwargs):
            with self.conn:
                yield self.conn
        self.db = patch.object(gmc, 'get_db', db)
        self.db.start()
        self.addCleanup(self.db.stop)
        self.addCleanup(self.conn.close)
        gmc.initialize()
        self.conn.execute('CREATE TABLE product_variants (product_id, variant_id, sku, title, store_name)')
        self.conn.execute("INSERT INTO product_variants VALUES ('123', '456', 'SKU', 'Dress', 'TDO')")
        self.file = patch.object(gmc.Path, 'is_file', return_value=True)
        self.file.start()
        self.addCleanup(self.file.stop)
        self.status = {'productId': 'online:en:US:shopify_US_123_456', 'destinationStatuses': [{'destination': 'Shopping', 'reportingContext': 'SHOPPING_ADS', 'status': 'approved', 'approvedCountries': ['US']}], 'itemLevelIssues': []}

    def test_save_and_cache_invalidation(self):
        before = gmc.snapshot_revision()
        with patch.object(gmc, 'fetch_product_statuses', return_value=[self.status]) as fetch:
            result = gmc.sync_product('123', 'US')
        self.assertEqual(result['summary']['gmc_approval_status'], 'approved')
        self.assertNotEqual(before, gmc.snapshot_revision())
        self.assertEqual(len(fetch.call_args.args[2]), len(gmc.FEED_LABELS))
        self.assertTrue(gmc.read_product_details('123')['manual_sync'])

    def test_failure_keeps_previous_data(self):
        with patch.object(gmc, 'fetch_product_statuses', return_value=[self.status]):
            gmc.sync_product('123')
        before = gmc.snapshot_revision()
        with patch.object(gmc, 'fetch_product_statuses', side_effect=RuntimeError('network')):
            with self.assertRaises(HTTPException) as caught:
                gmc.sync_product('123')
        self.assertEqual(caught.exception.status_code, 502)
        self.assertEqual(before, gmc.snapshot_revision())
        self.assertEqual(gmc.read_product_details('123')['summary']['gmc_approval_status'], 'approved')

    def test_manual_sync_can_finish_during_background_scan(self):
        def fetch(*args):
            self.conn.execute("UPDATE gmc_sync_state SET owner='worker', lease_until=?", (gmc.time.time()+60,))
            return [self.status]
        with patch.object(gmc, 'fetch_product_statuses', side_effect=fetch):
            result = gmc.sync_product('123')
        self.assertEqual(result['summary']['gmc_approval_status'], 'approved')
        self.assertEqual(self.conn.execute('SELECT owner FROM gmc_sync_state').fetchone()[0], 'worker')

    def test_background_publish_preserves_newer_manual_result(self):
        from datetime import datetime, timezone, timedelta
        started = datetime.now(timezone.utc) - timedelta(minutes=1)
        self.conn.execute("UPDATE gmc_sync_state SET owner='worker', lease_until=?", (gmc.time.time()+60,))
        with patch.object(gmc, 'fetch_product_statuses', return_value=[self.status]):
            manual = gmc.sync_product('123')
        gmc._publish_staged('worker', started, 0, {'123': [{'variant_id': '456', 'sku': 'SKU', 'title': 'Dress'}]}, False)
        saved = gmc.read_product_details('123')
        self.assertEqual(saved['fetched_at'], manual['fetched_at'])
        self.assertEqual(saved['summary']['gmc_approval_status'], 'approved')

    def test_missing_credentials(self):
        with patch.object(gmc.Path, 'is_file', return_value=False):
            with self.assertRaises(HTTPException) as caught:
                gmc.sync_product('123')
        self.assertEqual(caught.exception.status_code, 503)


if __name__ == '__main__':
    unittest.main()
