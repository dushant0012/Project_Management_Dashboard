import copy
import sqlite3
import unittest
from contextlib import contextmanager
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from routes import record_tools as tools


class RecordToolsTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.db.execute("CREATE TABLE users_data(id INTEGER, name TEXT, username TEXT)")
        self.db.execute("INSERT INTO users_data VALUES(1,'Manager','manager')")
        self.db.commit()
        @contextmanager
        def connection(**kwargs):
            with self.db:
                yield self.db
        self.user = {"id": 1, "edit": True, "sections": {"shipstation_exceptions", "risky_orders", "warehouse"}}
        self.patches = [patch.object(tools, "get_db", connection), patch.object(tools, "get_user_db", connection),
                        patch.object(tools, "check_section_access", lambda user, section, need_edit=False: section in user["sections"] and (not need_edit or user["edit"]))]
        for item in self.patches: item.start()
        app = FastAPI(); app.include_router(tools.router)
        app.dependency_overrides[tools.get_current_user] = lambda: self.user
        self.client = TestClient(app)
        self.base = "/api/record-tools/action-queue"
        self.identity = {"order": "223982", "store": "TDO"}

    def tearDown(self):
        self.client.close()
        for item in self.patches: item.stop()
        self.db.close()

    def get(self, identity=None, base=None):
        response = self.client.get((base or self.base) + "/state", params=identity or self.identity)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_shared_order_work_isolated_by_order_and_store(self):
        response = self.client.post(self.base + "/ops", json={**self.identity, "expected_version": 0,
            "ops": [{"target": "checklist", "op": "add", "value": {"id": "check1", "text": "Check stock"}}]})
        self.assertEqual(response.status_code, 200, response.text)
        self.user["id"] = 2
        self.assertEqual(self.get()["state"]["checklist"][0]["text"], "Check stock")
        self.assertEqual(self.get({"order": "223982", "store": "The Dress Outlet"}, "/api/record-tools/shipping-cost")["version"], 1)
        self.assertEqual(self.get({"order": "223982", "store": "WDO"})["state"]["checklist"], [])
        self.assertEqual(self.get({"order": "different", "store": "TDO"})["state"]["checklist"], [])

    def test_unknown_store_and_page_never_merge(self):
        a = tools.record_key("action-queue", tools.Identity(order="1"))
        b = tools.record_key("risky-orders", tools.Identity(order="1"))
        self.assertNotEqual(a, b)
        self.assertNotEqual(a, tools.record_key("action-queue", tools.Identity(scope="page")))

    def test_default_layout_existing_orders_without_copying_work(self):
        payload = {**self.identity, "expected_version": 0, "apply_to_all": True,
                   "tools": [{"kind": "subtasks", "title": "Fulfillment", "placement": "inline"}]}
        response = self.client.put(self.base + "/layout", json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.get({"order": "other", "store": "TDO"})["tools"][0]["title"], "Fulfillment")
        self.assertEqual(self.get({"order": "other", "store": "TDO"})["state"]["steps"], [])
        self.assertEqual(self.get({"scope": "page"})["tools"], [])
        self.assertEqual(self.client.put(self.base + "/layout", json=payload).status_code, 409)

    def test_nested_steps_and_atomic_conflicts(self):
        ops = [{"target": "steps", "op": "add", "value": {"id": "parent", "text": "Review order"}},
               {"target": "steps", "op": "add", "path": ["parent"], "value": {"id": "child", "text": "Check address"}},
               {"target": "checklist", "op": "add", "step_path": ["parent", "child"], "value": {"id": "check", "text": "Verified"}}]
        response = self.client.post(self.base + "/ops", json={**self.identity, "expected_version": 0, "ops": ops})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.get()["state"]["steps"][0]["subtasks"][0]["checklist"][0]["text"], "Verified")
        self.assertEqual(self.client.post(self.base + "/ops", json={**self.identity, "expected_version": 0, "ops": ops}).status_code, 409)
        before = copy.deepcopy(self.get())
        response = self.client.post(self.base + "/ops", json={**self.identity, "expected_version": 1, "ops": [
            {"target": "steps", "op": "update", "path": ["parent"], "value": {"text": "Changed"}},
            {"target": "steps", "op": "delete", "path": ["missing"]}]})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.get()["state"], before["state"])

    def test_permissions_and_invalid_identity(self):
        self.user["edit"] = False
        self.assertFalse(self.get()["can_edit"])
        self.assertEqual(self.client.put(self.base + "/layout", json={**self.identity, "tools": [], "expected_version": 0}).status_code, 403)
        self.user["sections"] = set()
        self.assertEqual(self.client.get(self.base + "/state", params=self.identity).status_code, 403)
        self.user["sections"] = {"warehouse"}
        self.assertEqual(self.client.get(self.base + "/state").status_code, 422)


if __name__ == "__main__": unittest.main()
