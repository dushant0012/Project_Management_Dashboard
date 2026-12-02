"""Pick Desk (/v2/pick-desk) runs on its own API (/api/pick-desk). This source
only gives it the shared v2 pieces: a look (Customize, added columns, who sees
which section), per-line values for added columns, and the work-done summary.
Rows are just the lines that have saved values, so their meta comes back."""

from __future__ import annotations

from typing import Any

from v2 import store
from v2.contract import Source, row


def load(**_: Any) -> dict[str, Any]:
    ids = store.all_meta("pick-desk").keys()
    return {"fields": [], "rows": [row(i, {}) for i in ids], "meta": {"no_range": True}}


SOURCE = Source(key="pick-desk", section="order_management", load=load)
