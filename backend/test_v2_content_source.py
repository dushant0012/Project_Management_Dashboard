"""The Content Master V2 source wraps list_content_data: paging, writer, type and search filters."""
import os
import tempfile
import unittest

os.environ.setdefault("DB_DIR", tempfile.mkdtemp())


class ContentSourceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import database
        for name in ("init_user_db", "init_db"):
            try:
                getattr(database, name)()
            except Exception:
                pass
        with database.get_db() as c:
            for i in range(5):
                c.execute("INSERT OR IGNORE INTO content_data(date,live_url,employee,status,type) VALUES (?,?,?,?,?)",
                          (f"2026-11-0{i + 1}", f"https://www.thedressoutlet.com/blogs/news/post-{i}", "Ann" if i % 2 else "Bob", "Live", "Blog"))

    def test_pages_and_filters(self):
        from v2.sources import SOURCES
        load = SOURCES["content"].load
        out = load(limit=3, sort="date", desc=True, user={})
        self.assertEqual(out["meta"]["total"], 5)
        self.assertEqual(len(out["rows"]), 3)
        self.assertEqual(out["rows"][0]["title"], "Post 4")
        self.assertEqual(load(store_key="Ann", user={})["meta"]["total"], 2)
        self.assertEqual(load(start="2026-01-01", end="2026-01-31", user={})["meta"]["total"], 5)
        self.assertEqual(load(q="post", user={})["meta"]["total"], 5)
        self.assertEqual(load(group="Blog", status="Live", user={})["meta"]["total"], 5)

    def test_health_buckets(self):
        import database
        from v2.sources import SOURCES
        load = SOURCES["content"].load
        with database.get_db() as c:
            cid = c.execute("SELECT id FROM content_data ORDER BY id LIMIT 1").fetchone()[0]
            c.execute("INSERT OR REPLACE INTO content_reviews(content_id, status, score, completed_at) VALUES (?, 'completed', 30, '2026-11-01')", (cid,))
        out = load(user={})
        self.assertEqual(out["meta"]["health_counts"]["problem"], 1)
        self.assertEqual(out["meta"]["health_counts"]["idle"], 4)
        self.assertEqual(load(status="problem", user={})["meta"]["total"], 1)
        self.assertEqual(load(status="idle", user={})["meta"]["total"], 4)
        bad = [r for r in out["rows"] if r["id"] == str(cid)][0]
        self.assertEqual(bad["findings"][0]["severity"], "problem")


if __name__ == "__main__":
    unittest.main()
