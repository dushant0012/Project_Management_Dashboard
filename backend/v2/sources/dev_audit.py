"""Dev (/v2/dev): every developer audit of the storefront, with its result.

Read from the "Developer Audit" tab of the audit sheet: one line per check
(DV-001 ...), what was found, the proof and the fix. Nothing is typed in here;
the sheet is the record, so a re-test there shows up on the next read.
"""

from __future__ import annotations

from typing import Any

from v2.contract import Field, Source, row

PAGE = "dev"
SHEET = "1uZUoV47nkMrZW4O55tWCVQmjGbK0XAAyxE-3rRmvjMo"
RANGE = "'Developer Audit'!A2:P1000"
SHEET_URL = f"https://docs.google.com/spreadsheets/d/{SHEET}"

# First word of the sheet's "Result / error found?" column -> what the page calls it.
_STATE = {"PASS": "Passed", "FAIL": "Failed", "WARNING": "Warning", "NOT": "Not tested", "UNVERIFIED": "Half checked", "LIMITED": "Half checked"}
_PRIORITIES = ["Critical", "High", "Medium", "Low"]

FIELDS = [
    Field("result", "Result", "status"),
    Field("found", "What was found"),
    Field("category", "Area"),
    Field("subcategory", "Part"),
    Field("priority", "Priority", "status"),
    Field("fix", "Fix / next step"),
    Field("needs", "Needed to finish", description="What the tester still needs before this check can be completed."),
    Field("how", "How it is checked"),
    Field("pass_when", "Passes when"),
    Field("proof", "Proof", "url"),
    Field("tested", "Tested on", "date"),
    Field("failed", "Failed", "number", "sum"),
    Field("warning", "Warnings", "number", "sum"),
    Field("passed", "Passed", "number", "sum"),
    Field("open", "Not finished", "number", "sum"),
    Field("checks", "Checks", "number", "sum"),
]


def _state(result: str) -> str:
    words = result.upper().split()
    if result.upper().startswith("NOT APPLICABLE"):
        return "Not applicable"
    return _STATE.get(words[0] if words else "", "Not tested")


def _detail(result: str) -> str:
    """ "FAIL — one broken destination" -> "One broken destination"."""
    tail = result.split("—", 1)[1].strip() if "—" in result else ""
    return tail[:1].upper() + tail[1:]


def _row(cells: list[str]) -> dict[str, Any] | None:
    c = [str(x or "").strip() for x in cells] + [""] * 16
    if not c[0].upper().startswith("DV-"):
        return None
    state = _state(c[10])
    priority = c[7].title() if c[7].title() in _PRIORITIES else "Medium"
    findings = []
    if state in ("Failed", "Warning"):
        findings.append({
            "key": "failed" if state == "Failed" else "warning",
            "label": _detail(c[10]) or state,
            "severity": "problem" if state == "Failed" else "attention",
            "message": c[11], "source": "Developer Audit sheet",
            "fix": [c[12]] if c[12] else [],
            "human": "A developer makes the theme change; someone re-tests it in the sheet.",
            "task_title": f"{c[0]}: {c[3]}"[:120],
        })
    return row(c[0], {
        "name": c[3], "result": state, "found": c[11], "category": c[1], "subcategory": c[2], "priority": priority,
        "fix": c[12], "needs": c[15] if state in ("Not tested", "Half checked") else "", "how": c[4], "pass_when": c[6],
        "proof": c[13].split()[0] if c[13] else "", "tested": c[14],
        "failed": int(state == "Failed"), "warning": int(state == "Warning"), "passed": int(state == "Passed"),
        "open": int(state in ("Not tested", "Half checked")), "checks": 1,
    }, group=priority.lower(), title=c[3], subtitle=f"{c[0]} · {c[1]} › {c[2]}", findings=findings)


def load(**_: Any) -> dict[str, Any]:
    from services.sheets import read_sheet_cached

    rows = [r for r in (_row(x) for x in read_sheet_cached(SHEET, RANGE)) if r]
    used = {r["group"] for r in rows}
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "no_range": True,
            "groups": [{"key": p.lower(), "label": p} for p in _PRIORITIES if p.lower() in used],
            "latest_data_date": max((r["fields"]["tested"] for r in rows), default="") or None,
            "sheet_url": SHEET_URL,
            "total": len(rows),
        },
    }


SOURCE = Source(key=PAGE, section="task_management", load=load)


def _self_check() -> None:
    assert _state("FAIL — error confirmed") == "Failed" and _state("PASS") == "Passed"
    assert _state("NOT TESTED — not a pass") == "Not tested" and _state("NOT APPLICABLE — no video") == "Not applicable"
    assert _state("") == "Not tested" and _detail("FAIL — one broken destination") == "One broken destination"
    assert _row(["", "Homepage"]) is None
    r = _row(["DV-9", "Footer", "Links", "Footer link broken", "", "", "", "high", "", "Yes", "FAIL — one broken destination", "404 on /x", "Fix link", "https://a.b\nhttps://c.d", "2026-10-03", ""])
    assert r["group"] == "high" and r["findings"][0]["severity"] == "problem" and r["fields"]["proof"] == "https://a.b"
    print("ok")


if __name__ == "__main__":
    _self_check()
