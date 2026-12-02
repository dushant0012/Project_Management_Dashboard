# Loaded with the other Customer Master routes.
from typing import Literal

from pydantic import Field

from services import item_subtasks


_CUSTOMER_RECORD_SCOPE = "customer_master:work"
_view_customer_record = require_section("w_list", need_sub_edit_details=True)
_edit_customer_record = require_section("w_list", need_edit=True, need_sub_edit_details=True)


class CustomerRecordSubtasks(BaseModel):
    subtasks: list[dict] = Field(max_length=item_subtasks.MAX_SUBTASKS)
    previous: list[dict] = Field(max_length=item_subtasks.MAX_SUBTASKS)


class CustomerRecordFileChange(BaseModel):
    target: Literal["files", "approvals"]
    op: Literal["add", "update", "delete", "set", "set_all"]
    id: str | None = Field(default=None, max_length=40)
    kind: Literal["source", "images", "videos"] | None = None
    status: str | None = Field(default=None, max_length=40)
    value: dict[str, str | bool] | None = None


class CustomerRecordTagCategory(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    tags: list[str] = Field(max_length=200)


class CustomerRecordTagCatalog(BaseModel):
    categories: list[CustomerRecordTagCategory] = Field(max_length=60)
    selected_tags: list[str] = Field(max_length=250)
    revision: str = Field(min_length=64, max_length=64)


def _customer_record_work_key(customer_id: int) -> str:
    from database import get_db

    if not 0 < customer_id < 2 ** 63:
        raise HTTPException(422, "Invalid customer ID")
    with get_db() as conn:
        if conn.execute("SELECT 1 FROM customer_master WHERE id = ?", (customer_id,)).fetchone() is None:
            raise HTTPException(404, "This customer is no longer in Customer Master")
    return str(customer_id)


def _customer_record_files(details: dict) -> dict:
    return {"files": details["files"], "approvals": details["approvals"]}


def _customer_record_tags(key: str, details: dict) -> dict:
    return {"exists": True, "record_exists": True, "tab_name": "Tags", "source_id": key,
            "categories": details["tag_categories"], "selected_tags": details["tags"], "revision": details["tag_revision"]}


@router.get("/record-work/{customer_id}")
def get_customer_record_work(customer_id: int, user: dict = Depends(_view_customer_record)):
    key = _customer_record_work_key(customer_id)
    return {"subtasks": item_subtasks.read_one(_CUSTOMER_RECORD_SCOPE, key),
            **_customer_record_files(item_subtasks.read_details(_CUSTOMER_RECORD_SCOPE, key))}


@router.put("/record-work/{customer_id}/subtasks")
def update_customer_record_subtasks(customer_id: int, data: CustomerRecordSubtasks, user: dict = Depends(_edit_customer_record)):
    return item_subtasks.write(_CUSTOMER_RECORD_SCOPE, _customer_record_work_key(customer_id), data.subtasks, user,
                               previous=item_subtasks.clean(data.previous))


@router.patch("/record-work/{customer_id}/files")
def update_customer_record_files(customer_id: int, data: CustomerRecordFileChange, user: dict = Depends(_edit_customer_record)):
    return _customer_record_files(item_subtasks.apply_detail_change(
        _CUSTOMER_RECORD_SCOPE, _customer_record_work_key(customer_id), data.model_dump(exclude_none=True), user))


@router.get("/record-work/{customer_id}/tags")
def get_customer_record_tags(customer_id: int, user: dict = Depends(_view_customer_record)):
    key = _customer_record_work_key(customer_id)
    return _customer_record_tags(key, item_subtasks.read_details(_CUSTOMER_RECORD_SCOPE, key))


@router.put("/record-work/{customer_id}/tags")
def update_customer_record_tags(customer_id: int, data: CustomerRecordTagCatalog, user: dict = Depends(_edit_customer_record)):
    key = _customer_record_work_key(customer_id)
    return _customer_record_tags(key, item_subtasks.save_tag_catalog(
        _CUSTOMER_RECORD_SCOPE, key, [category.model_dump() for category in data.categories], data.selected_tags, data.revision, user))
