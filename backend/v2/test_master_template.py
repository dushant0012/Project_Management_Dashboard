import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from auth import get_current_user
from v2.router import router


class MasterTemplateTests(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(router)
        self.user = {"id": 1, "name": "Test", "role": "admin"}
        self.app.dependency_overrides[get_current_user] = lambda: self.user
        self.client = TestClient(self.app)
        self.saved = {}

    def save(self, key, data, **kwargs):
        self.saved[key] = data
        return data

    def test_round_trip_is_separate_from_page_and_legacy_settings(self):
        with patch("v2.router.store.save_workspace", side_effect=self.save), patch(
            "v2.router.store.get_workspace", side_effect=lambda key, seed: self.saved.get(key, {})
        ):
            payload = {"accent": "#2563eb", "addedColumns": [{"key": "master_checked", "label": "Checked", "type": "choice", "options": ["yes", "no"]}]}
            self.assertEqual(self.client.put("/api/v2/master-template/look", json=payload).status_code, 200)
            data = self.client.get("/api/v2/master-template/look").json()
            self.assertEqual(data["accent"], payload["accent"])
            self.assertEqual(data["addedColumns"], payload["addedColumns"])
            self.assertEqual(list(self.saved), ["master-template-v2:look"])

    def test_viewer_cannot_change_shared_settings(self):
        self.user = {"id": 2, "role": "viewer"}
        with patch("auth.check_section_access", return_value=False), patch("v2.router.store.save_workspace") as save:
            self.assertEqual(self.client.put("/api/v2/master-template/look", json={}).status_code, 403)
            save.assert_not_called()

    def test_rejects_permissions_and_malformed_columns(self):
        for data in [{"tabAccess": {}}, {"title": "Products"}, {"accent": "invalid"}, {"addedColumns": [{"key": "unsafe", "type": "bad"}]}]:
            self.assertEqual(self.client.put("/api/v2/master-template/look", json=data).status_code, 422)

    def test_full_design_and_pins_round_trip(self):
        payload = {"design": {"fontFamily": "Poppins", "headerStyle": "solid", "headerColor": "#9333ea",
            "rowHeight": "comfortable", "stripes": True, "gridLines": True, "corners": "pill",
            "filterHeight": "lg", "buttonStyle": "outline", "popup": "side",
            "popupTabs": [{"id": "analytics", "place": "overview", "hidden": False}],
            "popupParts": {"chart": False, "variants": True, "notes": False}}, "pinnedColumns": ["name", "inventory"]}
        with patch("v2.router.store.save_workspace", side_effect=self.save):
            response = self.client.put("/api/v2/master-template/look", json=payload)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["design"], payload["design"])
            self.assertEqual(response.json()["pinnedColumns"], payload["pinnedColumns"])
        for invalid in [{"pinnedColumns": ["a", "b", "c"]}, {"design": {"popup": "bad"}}, {"design": {"permissions": {}}}]:
            self.assertEqual(self.client.put("/api/v2/master-template/look", json=invalid).status_code, 422)


if __name__ == "__main__":
    unittest.main()
