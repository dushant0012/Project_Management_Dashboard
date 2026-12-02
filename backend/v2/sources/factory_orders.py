"""Factory Orders · one style's life from the agent's first photo to reorder.

Levels: offer → develop (design, swatches, AI redesign) → purchase order +
deposit → production (+ wholesale pre-sell) → shipping China → US →
listing (can start during production) → selling + reorder.

For now the data is a sample for style 1397 kept in the page workspace
(v2/data/factory_workspace.json seeds it); the page saves edits back there.
Names and numbers in the sample are changed.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from v2 import store
from v2.contract import Source

PAGE = "factory-orders"
_DATA = Path(__file__).resolve().parent.parent / "data"


def workspace(**_: Any) -> dict[str, Any]:
    try:
        return json.loads((_DATA / "factory_workspace.json").read_text())
    except (OSError, ValueError):
        return {"styles": {}}


def load(**_: Any) -> dict[str, Any]:
    ws = store.get_workspace(PAGE, workspace())
    rows = [
        {"id": k, "fields": {"style": k, "name": s.get("name", ""), "factory": s.get("factory", "")}, "title": k, "subtitle": s.get("name", "")}
        for k, s in (ws.get("styles") or {}).items()
    ]
    return {
        "fields": [{"key": "style", "label": "Style", "type": "text", "summary": "none", "description": ""}],
        "rows": rows,
        "meta": {"no_range": True, "sample_note": ws.get("sample_note", "")},
    }


SOURCE = Source(key=PAGE, section="products", load=load, workspace=workspace)
