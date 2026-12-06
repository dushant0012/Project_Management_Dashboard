"""The shape every v2 source returns, shared by all templates.

A page response is::

    {
      "fields": [Field, ...],   # how to show, sort and total each column
      "rows":   [Row, ...],     # flat list; parent_id gives nesting
      "meta":   {...},          # page-level extras (date range, last sync, ...)
    }

Rows stay flat so the frontend can nest, group, filter and search them the
same way for every page.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Literal

FieldType = Literal["text", "number", "percent", "currency", "date", "status", "image", "url"]
Summary = Literal["sum", "none"]


@dataclass(frozen=True)
class Field:
    key: str
    label: str
    type: FieldType = "text"
    summary: Summary = "none"
    description: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "label": self.label,
            "type": self.type,
            "summary": self.summary,
            "description": self.description,
        }


def row(
    row_id: str,
    fields: dict[str, Any],
    *,
    parent_id: str | None = None,
    group: str | None = None,
    title: str | None = None,
    subtitle: str | None = None,
    findings: list[dict[str, Any]] | None = None,
    review: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """One row. ``findings`` are problems a source already knows about (shown
    beside the template's own checks); ``review`` is the written opinion on
    the row: {verdict, tone, good[], wrong[], next}."""
    out = {
        "id": row_id,
        "parent_id": parent_id,
        "group": group,
        "title": title if title is not None else str(fields.get("name") or row_id),
        "subtitle": subtitle or "",
        "fields": fields,
    }
    if findings:
        out["findings"] = findings
    if review:
        out["review"] = review
    return out


@dataclass(frozen=True)
class Source:
    """A page's data source.

    ``section`` is the existing permission section a user needs to read it;
    ``load`` returns the page response; ``series`` (optional) returns a daily
    series for one row, used by the pop-up's trend tab.
    """

    key: str
    section: str
    load: Callable[..., dict[str, Any]]
    series: Callable[..., dict[str, Any]] | None = None
    # The page's team workspace: goal, numbers, plan, audits the bot runs,
    # skills — what used to live on the team's Communication board.
    workspace: Callable[..., dict[str, Any]] | None = None
    # Where the page's numbers come from and whether each feed works: called with the
    # page's own meta, returns connection cards (see v2/connections.py).
    connections: Callable[..., list[dict[str, Any]]] | None = None
    extra: dict[str, Any] = field(default_factory=dict)
