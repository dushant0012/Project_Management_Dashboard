"""Content · every blog, collection and product text the writers publish.

Same data as the old Content page (``content_data`` plus the 30-day traffic,
Search Console, health score and Semrush columns), shown in the Master
Template V2. The rows come from ``routes.content.content_url_path.list_content_data``
so the numbers match the old page exactly; this file only maps the template's
paging, sorting and filters onto it.
"""

from __future__ import annotations

from typing import Any

from database import get_db
from v2.contract import Field, Source, row

PAGE = "content"

FIELDS = [
    Field("type", "Type", "status"),
    Field("status", "Status", "status"),
    Field("employee", "Writer"),
    Field("date", "Published", "date"),
    Field("pageviews", "Views", "number", "sum", "Page views in the chosen dates"),
    Field("impressions", "Impressions", "number", "sum", "Google impressions in the chosen dates"),
    Field("clicks", "Clicks", "number", "sum", "Google clicks in the chosen dates"),
    Field("avg_time", "Avg time (s)", "number"),
    Field("health", "Health", "number", description="Health score, 0 to 100"),
    Field("revenue", "Revenue", "currency", "sum"),
    Field("kw_volume", "Keyword volume", "number"),
    Field("kw_position", "Position", "number", description="Semrush rank for the main keyword"),
    Field("kw_change", "Rank change", "number"),
    Field("process", "Process"),
    Field("ai_human", "AI / Human"),
    Field("url", "Link", "url"),
]

# template sort key → list_content_data argument
_SORTS = {
    "date": "date_sort",
    "pageviews": "pageviews_sort",
    "impressions": "impr_clicks_sort",
    "avg_time": "avg_time_sort",
    "health": "health_score_sort",
    "revenue": "revenue_sort",
    "kw_volume": "semrush_volume_sort",
    "kw_position": "semrush_position_sort",
}


def _num(v: Any) -> float | int | None:
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(f) if f.is_integer() else round(f, 2)


def _title(r: dict[str, Any]) -> str:
    url = str(r.get("live_url") or "").split("?")[0].rstrip("/")
    tail = url.rsplit("/", 1)[-1] if url else ""
    return tail.replace("-", " ").strip().title() or url or f"Item {r.get('id')}"


def _fields(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": r.get("type") or "",
        "status": r.get("status") or "",
        "employee": r.get("employee") or "",
        "date": r.get("date") or "",
        "pageviews": _num(r.get("pageviews_30d")),
        "impressions": _num(r.get("impressions_30d")),
        "clicks": _num(r.get("clicks_30d")),
        "avg_time": _num(r.get("avg_time_seconds")),
        "health": _num(r.get("health_score")),
        "revenue": _num(r.get("revenue_30d")),
        "kw_volume": _num(r.get("semrush_volume")),
        "kw_position": _num(r.get("semrush_position")),
        "kw_change": _num(r.get("semrush_rank_change")),
        "process": r.get("process") or "",
        "ai_human": r.get("ai_human") or "",
        "url": r.get("live_url") or "",
        "image": r.get("image_url") or "",
        "admin_href": r.get("admin_href") or "",
    }


def _findings(f: dict[str, Any], title: str) -> list[dict[str, Any]]:
    score = f["health"]
    if score is None:
        return [{
            "key": "not-reviewed", "label": "Not reviewed", "severity": "attention", "source": "Content reviews",
            "message": "This page has no completed health review yet.",
            "task_title": f"Review {title}",
            "fix": ["Run the content review on this page", "Fix what the review flags", "Re-run the review"], "human": "",
        }]
    if score < 40:
        sev, label = "problem", "Low health score"
    elif score < 70:
        sev, label = "attention", "Health score could be better"
    else:
        return []
    return [{
        "key": "low-health", "label": label, "severity": sev, "source": "Content reviews",
        "message": f"Health score is {int(score)} out of 100.",
        "task_title": f"Improve {title}",
        "fix": ["Open the review and read what it flags", "Fix the biggest issues in the page text", "Re-run the review and check the score"], "human": "",
    }]


def _health_counts() -> dict[str, int]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT CASE WHEN s IS NULL THEN 'idle' WHEN s < 40 THEN 'problem' WHEN s < 70 THEN 'attention' ELSE 'good' END, COUNT(*) FROM ("
            "SELECT (SELECT cr.score FROM content_reviews cr WHERE cr.content_id = cd.id AND cr.status = 'completed' "
            "ORDER BY cr.completed_at DESC, cr.id DESC LIMIT 1) AS s FROM content_data cd) GROUP BY 1").fetchall()
    out = {"problem": 0, "attention": 0, "good": 0, "idle": 0}
    out.update({k: int(v) for k, v in rows})
    return out


def _lists() -> tuple[list[str], list[str], list[str], int, str | None]:
    with get_db() as conn:
        writers = [r[0] for r in conn.execute(
            "SELECT DISTINCT employee FROM content_data WHERE coalesce(employee,'')<>'' ORDER BY employee").fetchall()]
        types = [r[0] for r in conn.execute(
            "SELECT DISTINCT type FROM content_data WHERE coalesce(type,'')<>'' ORDER BY type").fetchall()]
        statuses = [r[0] for r in conn.execute(
            "SELECT DISTINCT status FROM content_data WHERE coalesce(status,'')<>'' ORDER BY status").fetchall()]
        total, newest = conn.execute("SELECT COUNT(*), MAX(date) FROM content_data").fetchone()
    return writers, types, statuses, int(total or 0), newest


def load(q: str = "", store_key: str = "", status: str = "", group: str = "", sort: str = "date",
         desc: bool = True, offset: int = 0, limit: int = 100, start: str | None = None, end: str | None = None,
         user: dict | None = None, **_: Any) -> dict[str, Any]:
    from routes.content.content_url_path import list_content_data

    limit = max(1, int(limit or 100))
    health = status if status in ("problem", "attention", "good", "idle") else ""
    args: dict[str, Any] = {
        "metrics_from": start or None,  # the date range moves the traffic window, not which pages show
        "metrics_to": end or None,
        "employee": store_key or None,
        "type": group or None,
        "status": None if health else (status or None),
        "health": health or None,
        "search": q.strip() or None,
        "page": int(offset or 0) // limit + 1,
        "per_page": limit,
        "include_metrics": True,
        "live_ga": False,  # stored traffic only, so the page opens in seconds
        "user": user or {},
    }
    if sort in _SORTS:
        args[_SORTS[sort]] = "desc" if desc else "asc"
    res = list_content_data(**args)

    rows = []
    for r in res.get("data", []):
        f = _fields(r)
        rows.append(row(
            str(r.get("id")), f, group=f["type"] or None, title=_title(r),
            subtitle=" · ".join(x for x in [f["type"], f["employee"], f["date"]] if x),
            findings=_findings(f, _title(r)),
        ))

    writers, types, statuses, all_total, newest = _lists()
    total = int(res.get("total") or 0)
    return {
        "fields": [f.to_dict() for f in FIELDS],
        "rows": rows,
        "meta": {
            "total": total, "offset": int(offset or 0), "limit": limit, "server": True,
            "start": res.get("metrics_from"), "end": res.get("metrics_to"),
            "health_counts": _health_counts(),
            "totals": {
                "items": total,
                "all_items": all_total,
                "writers": len(writers),
                "views": sum(x["fields"]["pageviews"] or 0 for x in rows),
                "clicks": sum(x["fields"]["clicks"] or 0 for x in rows),
            },
            "stores": writers,
            "store_keys": {w: w for w in writers},
            "groups": [{"key": t, "label": t} for t in types],
            "statuses": statuses,
            "data_through": newest,
        },
    }


SOURCE = Source(key=PAGE, section="content", load=load)
