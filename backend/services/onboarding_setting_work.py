from json import dumps, loads

from fastapi import HTTPException

from database import get_db
from services import work_item_ops


def _load(conn, key: tuple[str, int, str]) -> dict:
    row = conn.execute(
        "SELECT content_json FROM onboarding_setting_work WHERE workbook_id=? AND worksheet_id=? AND setting_id=?",
        key,
    ).fetchone()
    if row:
        return loads(row[0])
    return {"steps": [], "files": {"source": [], "images": [], "videos": []}, "approvals": {}}


def read(key: tuple[str, int, str]) -> dict:
    with get_db() as conn:
        return _load(conn, key)


def apply(key: tuple[str, int, str], ops: list[dict]) -> dict:
    if any(op.get("target") not in {"steps", "files", "approvals", "tags"}
           or (op.get("target") == "tags" and not op.get("step_path")) for op in ops):
        raise HTTPException(422, "Choose a subtask or attachment action.")
    with get_db(write=True) as conn:
        state = _load(conn, key)
        try:
            work_item_ops.apply_ops(state, ops)
        except (work_item_ops.OpError, TypeError, ValueError) as error:
            raise HTTPException(422, str(error)) from None
        conn.execute(
            """INSERT INTO onboarding_setting_work (workbook_id, worksheet_id, setting_id, content_json)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(workbook_id, worksheet_id, setting_id) DO UPDATE SET content_json=excluded.content_json""",
            (*key, dumps(state, ensure_ascii=False)),
        )
        return state
