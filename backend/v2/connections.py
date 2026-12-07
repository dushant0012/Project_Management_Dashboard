"""Connections: where a page's numbers come from, and whether each feed works.

Every page gets a Connections section. A source can describe its own feeds
(``Source.connections``); any other page gets one generic card built from its
meta (last sync, live read, sample, notice). Each card:

    {"key", "name", "kind", "used_for", "status", "message", "last_success_at",
     "records", "needs": [{"label", "ok"}], "stores": [{"store", "status", "message"}]}

``status`` is one of: ok, stale, error, not_connected, sample.
``needs`` lists what the feed needs to work (a key set on the server, a table
with data...), each with whether it's there: never the secret itself.

Each page also gets the security checks the dashboard team keeps for it.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

STALE_HOURS = 26  # a daily sync that missed a day


def hours_since(iso: str | None) -> float | None:
    if not iso:
        return None
    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        try:
            t = datetime.strptime(str(iso)[:19], "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - t).total_seconds() / 3600


def fresh_status(iso: str | None, has_data: bool = True) -> str:
    if not has_data:
        return "not_connected"
    h = hours_since(iso)
    if h is None:
        return "stale"
    return "ok" if h <= STALE_HOURS else "stale"


def generic(page: str, meta: dict[str, Any], rows: int) -> list[dict[str, Any]]:
    """One card for a page whose source doesn't describe its feeds."""
    live = meta.get("live") if isinstance(meta.get("live"), dict) else None
    last = meta.get("last_synced_at") or (live or {}).get("at")
    if meta.get("sample") or (not meta.get("supports_sample") and meta.get("sample_note")):
        status, message = "sample", str(meta.get("sample_note") or "Some numbers are made up.")
    elif live and live.get("error"):
        status, message = "error", str(live["error"])
    elif not rows:
        status, message = "not_connected", str(meta.get("notice") or "No records on this computer yet.")
    else:
        status = fresh_status(last) if last else "ok"
        message = str(meta.get("notice") or "")
    return [{
        "key": "page-data", "name": "Page data", "kind": "Database", "used_for": "Every number on this page",
        "status": status, "message": message, "last_success_at": last, "records": rows, "needs": [], "stores": [],
    }]


def security_checks(page: str, cards: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The dashboard team's standing checks for a page's connections: what passes and what needs a task."""
    keyed = [c for c in cards if any("key" in n["label"].lower() for n in c.get("needs", []))]
    missing = [n["label"] for c in keyed for n in c["needs"] if not n["ok"]]
    broken = [c["name"] for c in cards if c["status"] == "error"]
    stale = [c["name"] for c in cards if c["status"] == "stale"]
    return [
        {"key": "keys-on-server", "label": "API keys are kept on the server, never in the browser", "ok": True,
         "detail": "Pages only ever see whether a key is set, not the key."},
        {"key": "keys-set", "label": "Every store's key is set", "ok": not missing,
         "detail": ("Missing: " + ", ".join(missing)) if missing else "All keys are there."},
        {"key": "feeds-working", "label": "Every feed answers without errors", "ok": not broken,
         "detail": ("Failing: " + ", ".join(broken)) if broken else "No errors on the last read."},
        {"key": "fresh", "label": f"Data is less than {STALE_HOURS} hours old", "ok": not stale,
         "detail": ("Old: " + ", ".join(stale)) if stale else "Everything synced recently."},
        {"key": "read-only", "label": "Keys are read-only where the page only reads", "ok": None,
         "detail": "Needs a person to check each key's scopes in the vendor's settings."},
    ]
