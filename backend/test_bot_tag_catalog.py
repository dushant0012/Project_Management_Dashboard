import unittest
from unittest.mock import patch
from services import task_tag_catalog as service


class BotTagCatalogTests(unittest.TestCase):
    def test_initialize_copies_catalog_without_task_assignments(self):
        categories = [{"name": "Pin Tag", "tags": ["PinProm"]}]
        empty = ("book", [], None, "Bot Management", [], [], [])
        source = ("book", [], {"properties": {}}, "Task Management", [], categories, [{"key": "task:1"}])
        with patch.object(service, "_state", side_effect=[empty, source]), patch.object(service.catalogs, "_write_tag_catalog_worksheet") as write, patch.object(service.catalogs, "_tag_catalog_sheet_url", return_value="url"):
            self.assertTrue(service.initialize_bot_management()["created"])
            write.assert_called_once_with("book", "Bot Management", categories, [], existing_values=[])

    def test_existing_bot_tab_is_never_overwritten(self):
        state = ("book", [], {"properties": {}}, "Bot Management", [], [], [])
        with patch.object(service, "_state", return_value=state), patch.object(service.catalogs, "_write_tag_catalog_worksheet") as write, patch.object(service.catalogs, "_tag_catalog_sheet_url", return_value="url"):
            self.assertFalse(service.initialize_bot_management()["created"])
            write.assert_not_called()

    def test_bot_read_uses_sheet_and_not_old_task_tags(self):
        categories = [{"name": "Bot category", "tags": ["Sheet tag"]}]
        state = ("book", [], {"properties": {}}, "Bot Management", [], categories, [])
        with patch.object(service, "_state", return_value=state) as read, patch.object(service.catalogs, "_tag_catalog_sheet_url", return_value="url"):
            result = service.read(600, ["Old task tag"], tab_name="Bot Management")
            read.assert_called_once_with("Bot Management")
            self.assertEqual(result["categories"], categories)
            self.assertEqual(result["selected_tags"], [])
            self.assertEqual(result["source_id"], "bot-management")


if __name__ == "__main__":
    unittest.main()
