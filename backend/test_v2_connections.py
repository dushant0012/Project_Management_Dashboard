"""Connections section: generic cards, email feeds and the dashboard team's checks."""
import unittest
from datetime import datetime, timedelta, timezone

from v2 import connections as conn


def iso(hours_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours_ago)).isoformat()


class ConnectionsTest(unittest.TestCase):
    def test_fresh_and_stale(self):
        self.assertEqual(conn.fresh_status(iso(2)), "ok")
        self.assertEqual(conn.fresh_status(iso(40)), "stale")
        self.assertEqual(conn.fresh_status(None, has_data=False), "not_connected")

    def test_generic_card(self):
        card = conn.generic("x", {"last_synced_at": iso(1)}, 12)[0]
        self.assertEqual((card["status"], card["records"]), ("ok", 12))
        self.assertEqual(conn.generic("x", {"sample": True, "supports_sample": True, "sample_note": "made up"}, 3)[0]["status"], "sample")
        self.assertEqual(conn.generic("x", {}, 0)[0]["status"], "not_connected")
        self.assertEqual(conn.generic("x", {"live": {"error": "401"}}, 5)[0]["status"], "error")

    def test_checks(self):
        cards = [{"name": "Klaviyo API", "status": "error", "needs": [{"label": "Klaviyo key for UK", "ok": False}]},
                 {"name": "Sync", "status": "stale", "needs": []}]
        checks = {c["key"]: c for c in conn.security_checks("email-marketing", cards)}
        self.assertFalse(checks["keys-set"]["ok"])
        self.assertIn("UK", checks["keys-set"]["detail"])
        self.assertFalse(checks["feeds-working"]["ok"])
        self.assertFalse(checks["fresh"]["ok"])
        self.assertTrue(checks["keys-on-server"]["ok"])
        self.assertIsNone(checks["read-only"]["ok"])

    def test_email_cards_hide_secrets(self):
        from v2.sources import email_marketing as em
        cards = em.connections(meta={"live": {"live": True, "at": iso(0), "connected": ["TDO"], "failed": {}, "fetched": 40},
                                     "last_synced_at": iso(3), "latest_data_date": "2026-12-04", "unavailable": []}, rows=30)
        self.assertEqual([c["key"] for c in cards], ["klaviyo-live", "klaviyo-sync", "orders", "email-board"])
        text = repr(cards)
        from config import settings
        if settings.KLAVIYO_API_KEY:
            self.assertNotIn(settings.KLAVIYO_API_KEY, text)
        self.assertEqual(cards[1]["status"], "ok")


if __name__ == "__main__":
    unittest.main()
