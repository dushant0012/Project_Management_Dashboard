"""Local queue health and observation math; no external calls or guessed facts."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone


def timestamp(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else None
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None


def live_health(snapshot: dict, policy: dict, now: datetime) -> dict:
    coverage = snapshot.get("coverage") or {}
    configured = sorted(policy.get("configured_stores", {}))
    states = coverage.get("stores") or {}
    checked, fresh, failures = [], [], []
    successes, attempts = [], []
    for store in configured:
        state = states.get(store) or {}
        good = timestamp(state.get("last_good_at"))
        attempt = timestamp(state.get("last_attempt_at"))
        if attempt and attempt <= now:
            attempts.append(attempt)
        age = (now - good).total_seconds() if good else None
        if age is not None and 0 <= age <= policy["max_stale_hours"] * 3600:
            checked.append(store)
            successes.append(good)
        invalid_attempt = bool(state.get("last_attempt_at") and (attempt is None or attempt > now))
        successful = state.get("state") in {"success", "ok", "succeeded"} and not state.get("partial") and not invalid_attempt
        if successful and age is not None and 0 <= age < policy["fresh_minutes"] * 60:
            fresh.append(store)
        if not successful:
            failures.append(f"{store}: " + ("live check timestamp is invalid or in the future" if invalid_attempt else
                                           state.get("error") or "live check has not succeeded"))
    verified = bool(configured) and set(fresh) == set(configured)
    return {"configured_stores": configured, "checked_stores": checked,
            "coverage_verified": verified, "live_available": bool(checked),
            "live_last_success_at": min(successes).isoformat() if successes else "",
            "live_last_attempt_at": max(attempts).isoformat() if attempts else "",
            "failed_checks": failures,
            "coverage_note": (f"ShipStation sync healthy · All {len(configured)} stores checked" if verified else
                              f"{len(fresh)} of {len(configured)} configured stores checked within the freshness window" if configured else
                              "No ShipStation stores configured; coverage is unknown")}


def queue_health(summary: dict, *, source_available: bool, source_stale: bool, coverage: dict) -> dict:
    if not source_available and not coverage["live_available"]:
        return {"status": "data_unavailable", "label": "Data unavailable",
                "reason": "No current source is available. Retained cases require verification."}
    overdue, unassigned, acceptance = (summary[k] for k in
                                      ("overdue_orders", "urgent_unassigned", "no_carrier_acceptance"))
    if overdue or unassigned or acceptance:
        parts = [text for count, text in ((overdue, f"{overdue} orders overdue"),
                                         (unassigned, f"{unassigned} urgent unassigned"),
                                         (acceptance, f"{acceptance} awaiting carrier acceptance")) if count]
        return {"status": "needs_attention", "label": "Needs attention", "reason": ", ".join(parts)}
    review = summary.get("open_data_review", summary["data_review"])
    if source_stale or not coverage["coverage_verified"] or summary["due_today_no_label"] or review:
        return {"status": "at_risk", "label": "At risk",
                "reason": (f"{summary['due_today_no_label']} orders due today" if summary["due_today_no_label"] else
                           f"{review} cases need data review" if review else
                           "Source data is stale or store coverage is incomplete")}
    return {"status": "all_clear", "label": "All clear", "reason": "No overdue orders · " + coverage["coverage_note"]}


def ensure_observation_schema(db, table: str) -> None:
    columns = {r["name"] for r in db.execute(f"PRAGMA table_info({table})")}
    if "trusted" not in columns:
        db.execute(f"ALTER TABLE {table} ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0")


def record_observation(db, table: str, orders: list[dict], stores: list[str], trusted: bool, now: datetime) -> None:
    ids = sorted({row["exception_id"] for row in orders if not row["is_closed"]})
    incomplete = any(row.get("needs_review") for row in orders if not row["is_closed"])
    db.execute(f"""INSERT INTO {table}(observed_at,open_ids_json,stores_json,incomplete,trusted)
        VALUES(?,?,?,?,?) ON CONFLICT(observed_at) DO UPDATE SET open_ids_json=excluded.open_ids_json,
        stores_json=excluded.stores_json,incomplete=excluded.incomplete,trusted=excluded.trusted""",
        (now.isoformat(timespec="microseconds"), json.dumps(ids), json.dumps(sorted(stores)), int(incomplete), int(trusted)))


def _decoded_observations(observations: list[dict], now: datetime) -> list[dict]:
    result = []
    for row in observations:
        at = timestamp(row.get("observed_at"))
        if not at or at > now:
            continue
        try:
            ids, stores = json.loads(row["open_ids_json"]), json.loads(row["stores_json"])
            if not isinstance(ids, list) or not isinstance(stores, list) or not all(isinstance(value, str) for value in ids + stores):
                raise ValueError("Invalid identity list")
            result.append({**row, "at": at, "ids": set(ids), "stores": set(stores)})
        except (KeyError, TypeError, ValueError):
            # A malformed observation is a trust barrier, never an empty snapshot.
            result.append({"at": at, "trusted": 0, "incomplete": 1, "ids": set(), "stores": set()})
    return sorted(result, key=lambda row: row["at"])


def daily_movement(observations: list[dict], events: list[dict], current_ids: set[str], now: datetime,
                   *, current_trusted: bool = True) -> dict:
    """Count observed transitions in an exact 24-hour window, never interpolate.

    trusted=1 is a complete scheduled checkpoint, 2 is source-only evidence,
    and 0 is failed/unverified coverage. Source-only states may refine the
    boundary only inside a continuous verified chain with gaps <=90 minutes.
    """
    since = now - timedelta(hours=24)
    valid = _decoded_observations(observations, now)
    verified = [row for row in valid if row.get("trusted") == 1 and not row.get("incomplete") and row["stores"]]
    first = verified[-1]["at"] if verified else now
    stores = verified[-1]["stores"] if verified else set()
    for previous in reversed(verified[:-1]):
        barriers = [row for row in valid if previous["at"] < row["at"] <= first
                    and (row.get("trusted") not in (1, 2) or row.get("incomplete"))]
        if first - previous["at"] > timedelta(minutes=90) or previous["stores"] != stores or barriers:
            break
        first = previous["at"]
    unavailable = {"available": False, "new_count": None, "resolved_count": None, "backlog_change": None,
                   "since": "", "baseline_observed_at": "", "available_at": (first + timedelta(hours=24)).isoformat(),
                   "reason": "Collecting history — a full day of verified observations is required"}
    if not current_trusted:
        return {**unavailable, "available_at": "", "reason": "Current coverage or source facts are unverified; daily comparison is unavailable"}
    if not verified or now - verified[-1]["at"] > timedelta(minutes=90) or first > since:
        return unavailable
    chain = [row for row in valid if row["at"] >= first]
    if any(row.get("trusted") not in (1, 2) or row.get("incomplete") for row in chain):
        return unavailable
    baseline = next((row for row in reversed(chain) if row["at"] <= since), None)
    if baseline is None:
        return unavailable
    all_ids = set(current_ids).union(*(row["ids"] for row in valid if row.get("trusted") in (1, 2) and not row.get("incomplete")))
    changes = []
    for event in events:
        at = timestamp(event.get("created_at"))
        if not at or at <= baseline["at"] or at > now or event.get("action") == "legacy_assignment_migrated":
            continue
        try:
            details = json.loads(event.get("changes_json") or "{}")
            stage = details.get("stage") or {}
            closing = stage.get("after") == "Resolved" or event.get("action") == "source_reported_closed"
            reopening = stage.get("before") == "Resolved" and bool(stage.get("after")) and stage["after"] != "Resolved"
        except (TypeError, ValueError, AttributeError):
            return {**unavailable, "reason": "Workflow history is malformed; daily comparison requires review"}
        if closing or reopening:
            identity = event.get("order_id", "")
            related = {value for value in all_ids if identity and value.startswith(identity + "_")}
            if not related:
                return {**unavailable, "reason": "A workflow transition lacks observed case identities; daily comparison requires review"}
            changes.append((at, 0, {"related": related, "closing": closing, "identity": identity}))
    changes.extend((row["at"], 1, row["ids"]) for row in chain if row["at"] > baseline["at"])
    changes.append((now, 2, set(current_ids)))
    state, boundary = set(baseline["ids"]), set(baseline["ids"])
    opened, closed, workflow_closed = set(), set(), {}
    for at, kind, data in sorted(changes, key=lambda change: (change[0], change[1])):
        if kind == 0:
            if data["closing"]:
                affected = state & data["related"]
                if affected:
                    workflow_closed[data["identity"]] = affected
                next_state = state - affected
            else:
                affected = workflow_closed.get(data["identity"])
                if affected is None:
                    # Later observations still capture an enduring reopen, but an
                    # unobserved transient reopen needs exact case-level history.
                    return {**unavailable, "reason": "Reopened cases lack a prior observed closure; daily comparison requires review"}
                next_state = state | affected
        else:
            next_state = data
        if at <= since:
            boundary = set(next_state)
        else:
            opened |= next_state - state
            closed |= state - next_state
        state = set(next_state)
    return {"available": True, "new_count": len(opened), "resolved_count": len(closed),
            "backlog_change": len(current_ids) - len(boundary), "since": since.isoformat(),
            "baseline_observed_at": baseline["at"].isoformat(), "available_at": "",
            "reason": "Observed transitions over the last 24 hours; baseline uses the latest known state at the window boundary"}
