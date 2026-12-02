import contextlib
import io
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from services import shopify_service
import faire_service
import shopify4


class FaireCombinedSalesTests(unittest.TestCase):
    def test_accounts_normalization_and_canceled_items(self):
        orders = [{'created_at': '2026-11-22T00:00:00Z', 'items': [
            {'sku': 'DD1775-Black-14', 'quantity': 1},
            {'sku': '1775-Black-12', 'quantity': 8, 'state': 'CANCELED'}]}]
        with patch.object(faire_service, 'FaireService') as client:
            client.return_value.get_orders.return_value = orders
            items = faire_service.fetch_faire_sold_items('2026-09-24T00:00:00Z', [('FAIRE', 'a'), ('FAIRE_IM', 'b')])
        self.assertEqual(sum(i['quantity'] for i in items), 2)
        self.assertEqual({i['store_name'] for i in items}, {'FAIRE', 'FAIRE_IM'})
        self.assertEqual({i['sku'] for i in items}, {'1775-Black-14'})

    def test_live_combined_and_single_store_totals(self):
        date = datetime.now(timezone.utc).strftime('%Y-%m-%d')
        with patch.object(shopify_service, 'get_all_stores', return_value=[{'store_name': 'kos'}]), patch.object(shopify_service, '_fetch_orders_for_store_graphql', return_value=({date: 2}, {'1775-Black-12': 2})), patch.object(faire_service, 'fetch_faire_sold_items', return_value=[{'sku': '1775-Black-14', 'quantity': 1, 'date': date}, {'sku': '17750-Black-14', 'quantity': 9, 'date': date}]) as faire:
            result = shopify_service.fetch_style_orders('1775', 60, include_faire=True)
            self.assertEqual(sum(row['sold'] for row in result['daily']), 3)
            faire.reset_mock()
            result = shopify_service.fetch_style_orders('1775', 60, 'kos', include_faire=True)
            self.assertEqual(sum(row['sold'] for row in result['daily']), 2)
            faire.assert_not_called()

    def test_sync_repeat_and_failure_preserve_correct_totals(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            db = str(Path(tmp) / 'test.db')
            shopify4.init_db(db)
            with contextlib.closing(sqlite3.connect(db)) as c:
                c.execute("INSERT INTO dashboard (style,tdo_product_id,units_sold_30d) VALUES ('1775','123',99)")
                c.commit()
            date = datetime.now(timezone.utc).strftime('%Y-%m-%d')
            def shopify(store, creds, days):
                items = [{'sku': '1775-Black-12', 'quantity': 2, 'date': date, 'product_id': '123'}] if store == 'KOS' else []
                return items, [], items
            faire = [{'sku': '1775-Black-14', 'quantity': 1, 'date': date},
                     {'sku': 'DD1775-Black-10', 'quantity': 4, 'date': date}]
            with patch.object(shopify4, 'get_credentials', return_value={s: {'ok': True} for s in ['TDO', 'WDO', 'KOS', 'IM']}), patch.object(shopify4, '_fetch_orders_for_store', side_effect=shopify), patch.object(faire_service, 'fetch_faire_sold_items', return_value=faire) as fetch:
                for _ in range(2):
                    shopify4.fetch_sell_through_orders(db, skip_redo=True)
                    with contextlib.closing(sqlite3.connect(db)) as c:
                        self.assertEqual(c.execute('SELECT units_sold_30d,units_sold_60d,units_sold_90d,sold_12,merch_sold_30 FROM dashboard').fetchone(), (7, 7, 7, 7, 0))
                fetch.side_effect = RuntimeError('unavailable')
                with self.assertRaises(RuntimeError):
                    shopify4.fetch_sell_through_orders(db, skip_redo=True)
                with contextlib.closing(sqlite3.connect(db)) as c:
                    self.assertEqual(c.execute('SELECT units_sold_30d FROM dashboard').fetchone()[0], 7)


if __name__ == '__main__':
    unittest.main()
