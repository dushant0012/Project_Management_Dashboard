"""The Tasks page (/v2/tasks) itself has no records of its own; this source only
gives it a look (Customize) and a work-done summary under the Task Management section."""

from __future__ import annotations

from typing import Any

from v2.contract import Source


def load(**_: Any) -> dict[str, Any]:
    return {"fields": [], "rows": [], "meta": {"no_range": True}}


SOURCE = Source(key="tasks", section="task_management", load=load)
