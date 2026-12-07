"""Audit template · made-up records for the AI audit template page.

Shows the Board view of the Audit template (status / fix / group / owner columns,
cards with numbers, findings, owner, sub-rows) on sample rows, so it can be
designed without touching SEO, Customer Service or Ads. Nothing is stored.
"""

from __future__ import annotations

import random
from typing import Any

from v2.contract import Field, Source, row

PAGE = "audit-template"
GROUPS = [("running", "Running"), ("paused", "Paused"), ("ended", "Ended")]
OWNERS = ["Shweta", "Prabhdeep", "Farzan", ""]

FIELDS = [
    Field("image", "Picture", "image"),
    Field("status", "Status", "status"),
    Field("spend", "Spend", "currency", "sum"),
    Field("revenue", "Revenue", "currency", "sum"),
    Field("roas", "Return", "number"),
    Field("orders", "Orders", "number", "sum"),
    Field("ctr", "Click rate", "percent"),
]


def _finding(key: str, label: str, severity: str, message: str, fix: list[str]) -> dict[str, Any]:
    return {"key": key, "label": label, "severity": severity, "source": "Sample", "message": message, "task_title": None, "fix": fix, "human": ""}


def _records() -> list[dict[str, Any]]:
    rnd = random.Random(11)  # the same sample every time
    out = []
    for i in range(1, 19):
        spend = round(rnd.uniform(40, 900), 2)
        roas = round(rnd.uniform(0.3, 4.5), 2)
        orders = rnd.randint(0, 40)
        ctr = round(rnd.uniform(0.4, 3.2), 2)
        findings = []
        if roas < 1:
            findings.append(_finding("low-return", "Spends more than it earns", "problem", f"Return is {roas} (sample).", ["Pause the weakest items", "Move the budget to the best one"]))
        if ctr < 1:
            findings.append(_finding("low-ctr", "Few clicks", "attention", f"Click rate is {ctr}% (sample).", ["Change the first picture", "Shorten the first line"]))
        out.append({
            "id": f"audit-sample-{i}", "name": f"Sample item {i}", "group": GROUPS[i % 3][0], "owner": OWNERS[i % len(OWNERS)],
            "spend": spend, "revenue": round(spend * roas, 2), "roas": roas, "orders": orders, "ctr": ctr,
            "prev": {"spend": round(spend * rnd.uniform(0.7, 1.3), 2), "roas": round(roas * rnd.uniform(0.7, 1.3), 2), "orders": max(0, orders + rnd.randint(-6, 6))},
            "findings": findings,
        })
    return out


def load(q: str = "", **_: Any) -> dict[str, Any]:
    ql = q.strip().lower()
    rows: list[dict[str, Any]] = []
    totals = {"spend": 0.0, "revenue": 0.0, "orders": 0}
    for rec in _records():
        if ql and ql not in rec["name"].lower():
            continue
        fields = {"image": "", "status": rec["group"].title(), **{k: rec[k] for k in ("spend", "revenue", "roas", "orders", "ctr")}}
        r = row(rec["id"], fields, group=rec["group"], title=rec["name"], subtitle=f"Sample · {rec['owner'] or 'No owner'}", findings=rec["findings"])
        r["prev"] = rec["prev"]
        rows.append(r)
        for n in range(2):
            share = 0.6 if n == 0 else 0.4
            rows.append(row(f"{rec['id']}-{n}", {"image": "", "status": rec["group"].title(), "spend": round(rec["spend"] * share, 2), "revenue": round(rec["revenue"] * share, 2),
                                                  "roas": rec["roas"], "orders": round(rec["orders"] * share), "ctr": rec["ctr"]},
                         parent_id=rec["id"], group=rec["group"], title=f"Part {n + 1}", subtitle=rec["name"]))
        totals["spend"] += rec["spend"]; totals["revenue"] += rec["revenue"]; totals["orders"] += rec["orders"]
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {"total": len(rows), "groups": [{"key": k, "label": label} for k, label in GROUPS],
                 "totals": {k: round(v, 2) for k, v in totals.items()}, "no_range": True},
    }


SOURCE = Source(key=PAGE, section="seo", load=load)
