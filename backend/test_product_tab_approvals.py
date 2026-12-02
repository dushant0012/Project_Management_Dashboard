"""Isolated HTTP tests for shared tab approval persistence and authorization."""
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

from fastapi import APIRouter, Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel


class ProductTabApprovalTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.user = {"id": 1, "name": "Manager One", "role": "manager", "view": True, "edit": True}

        @contextmanager
        def get_db(**kwargs):
            with self.db:
                yield self.db

        def access(user, section, **kwargs):
            return user.get("view", False) and (not kwargs.get("need_edit") or user.get("edit", False))

        features = ModuleType("services.dashboard_features")
        def enforce(user, section, feature):
            if user.get("deny_feature"):
                raise HTTPException(403, "Feature denied")
        features.enforce_dashboard_feature = enforce
        self.feature_patch = patch.dict("sys.modules", {"services.dashboard_features": features})
        self.feature_patch.start()
        self.addCleanup(self.feature_patch.stop)
        self.addCleanup(self.db.close)
        router = APIRouter(prefix="/products")
        namespace = dict(__name__="routes.products", router=router, BaseModel=BaseModel,
                         Depends=Depends, HTTPException=HTTPException, get_db=get_db,
                         get_current_user=lambda: self.user, check_section_access=access,
                         _has_products_issues_access=lambda user: user.get("view", False),
                         datetime=datetime, timezone=timezone)
        path = Path(__file__).parent / "routes/products/tab_approvals.py"
        exec(compile(path.read_text(), str(path), "exec"), namespace)
        self.approval_namespace = namespace
        app = FastAPI()
        app.include_router(router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_shared_approval_independent_tabs_and_revocation(self):
        self.assertFalse(self.client.get("/products/tab-approvals/all").json()["approved"])
        approved = self.client.put("/products/tab-approvals/all", json={"approved": True})
        self.assertEqual(approved.status_code, 200)
        self.assertEqual(approved.json()["actor_name"], "Manager One")
        self.assertTrue(approved.json()["updated_at"])
        self.user = {"id": 2, "role": "client", "view": True, "edit": False}
        visible = self.client.get("/products/tab-approvals/all").json()
        self.assertTrue(visible["approved"])
        self.assertFalse(visible["can_approve"])
        self.assertFalse(self.client.get("/products/tab-approvals/price").json()["approved"])
        self.assertEqual(self.client.put("/products/tab-approvals/all", json={"approved": False}).status_code, 403)
        self.user = {"id": 3, "name": "Admin", "role": "admin", "view": True, "edit": True}
        self.assertFalse(self.client.put("/products/tab-approvals/all", json={"approved": False}).json()["approved"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM product_tab_approval_history").fetchone()[0], 2)

    def test_working_on_it_status(self):
        self.user = {"id": 4, "name": "Editor", "role": "employee", "view": True, "edit": True}
        self.assertEqual(self.client.get("/products/tab-approvals/price").json()["status"], "none")
        working =self.client.put("/products/tab-approvals/price", json={"status": "working"})
        self.assertEqual(working.status_code, 200)
        self.assertEqual(working.json()["status"], "working")
        self.assertFalse(working.json()["approved"])
        self.assertEqual(self.client.put("/products/tab-approvals/price", json={"status": "approved"}).status_code, 403)
        self.assertEqual(self.client.put("/products/tab-approvals/price", json={"status": "not_approved"}).json()["status"], "not_approved")
        self.assertEqual(self.client.put("/products/tab-approvals/price", json={"status": "none"}).json()["status"], "none")
        self.user = {"id": 1, "name": "Manager One", "role": "manager", "view": True, "edit": True}
        self.assertTrue(self.client.put("/products/tab-approvals/price", json={"status": "approved"}).json()["approved"])
        self.user = {"id": 4, "name": "Editor", "role": "employee", "view": True, "edit": True}
        self.assertEqual(self.client.put("/products/tab-approvals/price", json={"status": "working"}).status_code, 403)
        self.user = {"id": 5, "role": "client", "view": True, "edit": False}
        self.assertEqual(self.client.put("/products/tab-approvals/all", json={"status": "working"}).status_code, 403)
        self.assertEqual(self.client.put("/products/tab-approvals/all", json={"status": "done"}).status_code, 422)
        self.assertEqual(self.client.put("/products/tab-approvals/all", json={}).status_code, 422)

    def test_permission_and_input_validation(self):
        for role, edit in [("employee", True), ("manager", False)]:
            self.user.update(role=role, edit=edit)
            self.assertEqual(self.client.put("/products/tab-approvals/all", json={"approved": True}).status_code, 403)
        self.user.update(role="manager", edit=True, deny_feature=True)
        self.assertEqual(self.client.get("/products/tab-approvals/all").status_code, 403)
        self.user.update(deny_feature=False)
        self.assertEqual(self.client.put("/products/tab-approvals/unknown", json={"approved": True}).status_code, 422)
        self.assertEqual(self.client.put("/products/tab-approvals/all", json={"approved": "yes"}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
