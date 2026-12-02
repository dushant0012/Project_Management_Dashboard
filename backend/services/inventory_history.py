"""Read-only inventory history projections and local follow-up work.

Source rows are a replaceable snapshot, not quantities to apply. Stable identities
and check evidence survive sorted sheets, corrections and disappearing rows.
"""
from __future__ import annotations

from collections import Counter, defaultdict, deque
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import json
import re
from urllib.parse import urlsplit

HEADERS = (
    "Update Date", "SKU", "Operation", "Before", "After", "Diff", "Requested by",
    "Reason", "Source", "Store / Channel + Inventory Location", "Exact Applied Timestamp",
    "Result", "Verified Quantity + Checked Time", "Update / Batch ID",
)
SPREADSHEET_ID = "1_hoYOOAcoSUzdUkju2FGtJQdF_2pudisg0fm3fPqTQ8"
SHEET_URL = f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit#gid=0"
REFRESH_SECONDS = 900
DESTINATIONS = {"inventory_check": "Inventory check", "listings": "Listings", "out_of_stock": "Out of Stock investigation"}
UNKNOWN = {"", "n/a", "na", "none", "null", "unknown", "-", "not available"}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _hash(value) -> str:
    return hashlib.sha256(_json(value).encode("utf-8")).hexdigest()


def ensure_schema(conn) -> None:
    # Individual statements preserve the caller's atomic refresh transaction.
    statements = (
        """CREATE TABLE IF NOT EXISTS inventory_history_events (
            id TEXT PRIMARY KEY, style TEXT NOT NULL COLLATE NOCASE, sku TEXT NOT NULL,
            recorded_date TEXT, group_id TEXT NOT NULL, batch_id TEXT NOT NULL,
            source_row INTEGER NOT NULL, current INTEGER NOT NULL DEFAULT 1,
            payload_json TEXT NOT NULL, first_seen_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )""",
        "CREATE INDEX IF NOT EXISTS idx_ih_events_style ON inventory_history_events(style,current,recorded_date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_ih_events_sku ON inventory_history_events(style,sku,current,recorded_date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_ih_events_date ON inventory_history_events(current,recorded_date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_ih_events_group ON inventory_history_events(group_id,current)",
        """CREATE TABLE IF NOT EXISTS inventory_history_groups (
            id TEXT PRIMARY KEY, style TEXT NOT NULL COLLATE NOCASE, recorded_date TEXT,
            log_entry_count INTEGER NOT NULL, payload_json TEXT NOT NULL
        )""",
        "CREATE INDEX IF NOT EXISTS idx_ih_groups_style ON inventory_history_groups(style,recorded_date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_ih_groups_date ON inventory_history_groups(recorded_date DESC)",
        """CREATE TABLE IF NOT EXISTS inventory_history_sync (
            id INTEGER PRIMARY KEY CHECK(id=1), status TEXT NOT NULL,
            last_attempt_at TEXT, last_success_at TEXT, error TEXT, counts_json TEXT NOT NULL DEFAULT '{}'
        )""",
        """CREATE TABLE IF NOT EXISTS inventory_history_checks (
            work_order_id INTEGER PRIMARY KEY REFERENCES work_orders(sqlid),
            request_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
            style TEXT NOT NULL COLLATE NOCASE, group_id TEXT,
            event_ids_json TEXT NOT NULL, skus_json TEXT NOT NULL,
            source_snapshot_json TEXT NOT NULL, product_identity_json TEXT, destination TEXT NOT NULL,
            internal_note TEXT NOT NULL DEFAULT '', origin_url TEXT,
            created_by INTEGER NOT NULL, updated_by INTEGER NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )""",
        "CREATE INDEX IF NOT EXISTS idx_ih_checks_style ON inventory_history_checks(style,updated_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_ih_checks_group ON inventory_history_checks(group_id)",
    )
    for statement in statements:
        conn.execute(statement)
    if "product_identity_json" not in {row[1] for row in conn.execute("PRAGMA table_info(inventory_history_checks)")}:
        conn.execute("ALTER TABLE inventory_history_checks ADD COLUMN product_identity_json TEXT")


def _quantity(raw: str) -> int | float | None:
    if raw.strip().casefold() in UNKNOWN:
        return None
    try:
        value = Decimal(raw.strip())
        if not value.is_finite() or abs(value) > Decimal("1000000000000"):
            return None
        return int(value) if value == value.to_integral_value() else float(value)
    except InvalidOperation:
        return None


def _recorded_date(raw: str) -> str | None:
    # The live log uses ISO dates. Ambiguous locale dates are left unclaimed.
    try:
        return date.fromisoformat(raw.strip()).isoformat()
    except ValueError:
        return None


def _applied_timestamp(raw: str) -> str | None:
    if not re.search(r"\d[T ]\d{2}:\d{2}", raw):
        return None
    try:
        return datetime.fromisoformat(raw.strip().replace("Z", "+00:00")).isoformat()
    except ValueError:
        return None


def safe_slack_url(raw: str) -> str | None:
    try:
        parts = urlsplit(raw.strip())
        host = (parts.hostname or "").lower()
        valid_path = parts.path.startswith("/archives/") or (host == "app.slack.com" and bool(re.fullmatch(r"/client/[A-Za-z0-9]+/[A-Za-z0-9]+(?:/[A-Za-z0-9.]+)?/?",parts.path)))
        if (parts.scheme == "https" and host.endswith(".slack.com") and valid_path
                and not parts.username and not parts.password and parts.port in (None, 443)):
            return raw.strip()
    except ValueError:
        pass
    return None


def safe_origin_url(raw: str | None) -> str | None:
    if not raw:
        return None
    parts = urlsplit(raw)
    if (parts.scheme or parts.netloc or "\\" in raw or any(ord(ch) < 32 for ch in raw)
            or parts.path not in {"/listing", "/products", "/customer-master", "/inventory-update"}):
        raise ValueError("The originating page must be a dashboard link.")
    return raw


def recorded_scope(raw: str) -> tuple[str | None, str | None]:
    # A Slack channel is not an inventory location. Do not infer TDO from a SKU.
    match = re.search(r"(?:store\s*/\s*location|store\s*\+\s*location)\s*:\s*([^;]+)", raw, re.I)
    if match:
        parts = re.split(r"\s/\s|\s\|\s", match.group(1).strip())
        store = parts[0] if len(parts) <= 2 else ""
        location = parts[1] if len(parts) == 2 else ""
    else:
        store_match = re.search(r"\bstore\s*:\s*([^;]+)", raw, re.I)
        location_match = re.search(r"(?:inventory\s+)?location\s*:\s*([^;]+)", raw, re.I)
        store = store_match.group(1) if store_match else ""
        location = location_match.group(1) if location_match else ""
    return (None if store.strip().casefold() in UNKNOWN else store.strip(),
            None if location.strip().casefold() in UNKNOWN else location.strip())


def _scope_known(raw: str) -> bool:
    return all(recorded_scope(raw))


def derive_history(rows: list[list], *, first_source_row: int = 2) -> tuple[list[dict], list[dict]]:
    """Single shared derivation for style, arithmetic, mismatch and group net.

Only this function derives inventory values. Consumers format these projections;
neither endpoints nor the browser recompute source arithmetic.
    """
    entries = []
    groups = defaultdict(list)
    identity_occurrences = Counter()
    for source_row, row in enumerate(rows, first_source_row):
        if not any(str(cell).strip() for cell in row):
            continue
        raw = [str(row[i]) if i < len(row) and row[i] is not None else "" for i in range(14)]
        cells = [cell.strip() for cell in raw]
        sku = cells[1]
        style = sku.split("-", 1)[0]
        recorded = _recorded_date(cells[0])
        before, after, reported = [_quantity(cells[i]) for i in (3, 4, 5)]
        calculated = None if before is None or after is None else float(Decimal(str(after)) - Decimal(str(before)))
        if calculated is not None and calculated.is_integer():
            calculated = int(calculated)
        applied = _applied_timestamp(cells[10])
        issues = []
        if not sku:
            issues.append("Missing SKU")
        if not recorded:
            issues.append("Recorded date is missing or invalid")
        for index, value in zip((3, 4, 5), (before, after, reported)):
            if value is None and cells[index].casefold() not in UNKNOWN:
                issues.append(f"{HEADERS[index]} is not a valid quantity")
        if cells[10].casefold() not in UNKNOWN and not applied:
            issues.append("Applied timestamp is not a valid date and time")
        source_url = safe_slack_url(cells[8])
        if cells[8] and not source_url:
            issues.append("Source is not a confirmed Slack instruction link")
        batch = "" if cells[13].casefold() in UNKNOWN else cells[13]
        group_id = _hash([style, recorded or cells[0], cells[8]])
        stable = [batch, sku, cells[2], cells[9], applied or ""] if batch else cells
        identity_base = _hash(stable)
        occurrence = identity_occurrences[identity_base]
        identity_occurrences[identity_base] += 1
        entry_id = _hash([identity_base, occurrence])
        entry = {
            "id": entry_id, "group_id": group_id, "source_row": source_row,
            "style": style, "sku": sku, "recorded_date": recorded, "recorded_date_raw": raw[0],
            "operation": cells[2], "before": before, "after": after, "reported_diff": reported,
            "calculated_diff": calculated, "mismatch": calculated is not None and reported is not None and calculated != reported,
            "raw_before": raw[3], "raw_after": raw[4], "raw_reported_diff": raw[5],
            "requested_by": cells[6], "reason": raw[7], "source": raw[8], "source_url": source_url,
            "store_location_raw": raw[9], "exact_applied_raw": raw[10], "exact_applied_at": applied,
            "result": raw[11], "verified_quantity_raw": raw[12], "batch_id": batch,
            "scope_known": _scope_known(cells[9]), "issues": issues, "raw_cells": raw,
            "identity_key": identity_base, "identity_occurrence": occurrence,
        }
        entries.append(entry)
        groups[group_id].append(entry)
    for entry in entries:
        if identity_occurrences[entry["identity_key"]] > 1:
            entry["issues"].append("Repeated batch and variant; individual operations are not confirmed")
    projections = []
    for group_id, members in groups.items():
        first = members[0]
        unique_skus = {r["sku"] for r in members}
        batches = {r["batch_id"] for r in members}
        scopes = {r["store_location_raw"].strip() for r in members}
        # Guide p.4: group net = sum of calculable row differences. A repeated
        # batch+variant log counts once so the same change is never added twice.
        counted = {r["identity_key"]: r for r in reversed(members) if r["calculated_diff"] is not None}.values()
        unknown_reason = "One or more before or after quantities are unknown." if any(r["calculated_diff"] is None for r in members) else None
        net = None if unknown_reason else float(sum(Decimal(str(r["calculated_diff"])) for r in counted))
        if net is not None and net.is_integer():
            net = int(net)
        projections.append({
            "id": group_id, "style": first["style"], "recorded_date": first["recorded_date"],
            "recorded_date_raw": first["recorded_date_raw"], "source": first["source"], "source_url": first["source_url"],
            "requested_by": sorted({r["requested_by"] for r in members if r["requested_by"]}),
            "reasons": list(dict.fromkeys(r["reason"] for r in members if r["reason"])),
            "operations": sorted({r["operation"] for r in members if r["operation"]}),
            # Sheet columns J, L and N, offered as optional table columns (distinct, N/A dropped).
            **{key: sorted({str(r[field]).strip() for r in members if str(r[field] or "").strip().casefold() not in UNKNOWN})
               for key, field in (("store_locations", "store_location_raw"), ("results", "result"), ("batch_ids", "batch_id"))},
            "variant_count": len(unique_skus - {""}), "log_entry_count": len(members),
            "skus": sorted(unique_skus - {""}),
            "net_diff": net, "net_unknown_reason": unknown_reason,
            "mismatch_count": sum(r["mismatch"] for r in members),
            "issues": sorted({issue for r in members for issue in r["issues"]}), "checks": [],
        })
    return entries, projections


def _reconcile_identities(entries: list[dict], old: dict) -> None:
    """Match prior content before allocating identities inside ambiguous batches.

Sorting the sheet cannot switch a check to another repeated operation. An exact
unchanged sibling keeps its identity. A single remaining correction can retain
the prior identity; multiple unmatched corrections retain old evidence and get
new identities because their correspondence cannot be proven.
    """
    buckets, prior = defaultdict(list), defaultdict(list)
    for entry in entries:
        buckets[entry["identity_key"]].append(entry)
    for row in old.values():
        payload = json.loads(row["payload_json"])
        prior[payload["identity_key"]].append(payload)
    for key, members in buckets.items():
        previous = prior[key]
        unmatched = {r["id"]: r for r in previous}
        exact = defaultdict(deque)
        for previous_entry in previous:
            exact[_json(previous_entry["raw_cells"])].append(previous_entry)
        remaining = []
        for entry in sorted(members,key=lambda r: _json(r["raw_cells"])):
            matches = exact[_json(entry["raw_cells"])]
            match = matches.popleft() if matches else None
            if match:
                entry["id"], entry["identity_occurrence"] = match["id"], match["identity_occurrence"]
                unmatched.pop(match["id"])
            else:
                remaining.append(entry)
        if len(remaining) == len(unmatched) == 1:
            match = next(iter(unmatched.values()))
            remaining[0]["id"], remaining[0]["identity_occurrence"] = match["id"], match["identity_occurrence"]
            remaining = []
        ordinal = max((r["identity_occurrence"] for r in previous),default=-1) + 1
        for entry in remaining:
            entry["id"], entry["identity_occurrence"] = _hash([key,ordinal]), ordinal
            ordinal += 1


def import_rows(conn, rows: list[list], refreshed_at: str | None = None) -> dict:
    """Publish a complete, validated source snapshot in the caller's transaction."""
    if not rows or tuple(str(v).strip().casefold() for v in rows[0][:14]) != tuple(h.casefold() for h in HEADERS):
        raise ValueError("The inventory source headers do not match the expected 14 columns.")
    if len(rows) > 100001 or any(len(str(value)) > 50000 for row in rows for value in row):
        raise ValueError("The inventory source exceeds the supported refresh size.")
    ensure_schema(conn)
    stamp = refreshed_at or now_iso()
    entries, groups = derive_history(rows[1:])
    old = {r["id"]: dict(r) for r in conn.execute("SELECT id,payload_json,current FROM inventory_history_events")}
    _reconcile_identities(entries,old)
    counts = {"source_rows": len(rows) - 1, "populated_rows": len(entries), "blank_rows": len(rows) - 1 - len(entries),
              "active_rows": len(entries), "inserted": 0, "updated": 0, "unchanged": 0, "retired": 0,
              "invalid_rows": sum(bool(r["issues"]) for r in entries), "duplicate_rows": 0,
              "styles": len({r["style"] for r in entries if r["style"]})}
    active_ids = {r["id"] for r in entries}
    counts["retired"] = sum(bool(r["current"]) and key not in active_ids for key, r in old.items())
    counts["duplicate_rows"] = sum(n - 1 for n in Counter(_json(r["raw_cells"]) for r in entries).values() if n > 1)
    conn.execute("UPDATE inventory_history_events SET current=0 WHERE current=1")
    for entry in entries:
        existing = old.get(entry["id"])
        payload = _json(entry)
        if existing:
            prior = json.loads(existing["payload_json"])
            prior.pop("source_row", None)
            comparison = dict(entry)
            comparison.pop("source_row", None)
            counts["unchanged" if prior == comparison else "updated"] += 1
        else:
            counts["inserted"] += 1
        conn.execute("""INSERT INTO inventory_history_events
            (id,style,sku,recorded_date,group_id,batch_id,source_row,current,payload_json,first_seen_at,updated_at)
            VALUES (?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(id) DO UPDATE SET
            style=excluded.style,sku=excluded.sku,recorded_date=excluded.recorded_date,group_id=excluded.group_id,
            batch_id=excluded.batch_id,source_row=excluded.source_row,current=1,payload_json=excluded.payload_json,updated_at=excluded.updated_at""",
            (entry["id"],entry["style"],entry["sku"],entry["recorded_date"],entry["group_id"],entry["batch_id"],
             entry["source_row"],payload,stamp,stamp))
    conn.execute("DELETE FROM inventory_history_groups")
    conn.executemany("INSERT INTO inventory_history_groups(id,style,recorded_date,log_entry_count,payload_json) VALUES (?,?,?,?,?)",
                     [(g["id"],g["style"],g["recorded_date"],g["log_entry_count"],_json(g)) for g in groups])
    mark_sync(conn, status="connected", last_attempt_at=stamp, last_success_at=stamp, counts=counts)
    return counts


def mark_sync(conn, *, status: str, last_attempt_at: str, last_success_at: str | None = None,
              error: str | None = None, counts: dict | None = None) -> None:
    ensure_schema(conn)
    conn.execute("""INSERT INTO inventory_history_sync(id,status,last_attempt_at,last_success_at,error,counts_json)
        VALUES (1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,last_attempt_at=excluded.last_attempt_at,
        last_success_at=COALESCE(excluded.last_success_at,inventory_history_sync.last_success_at),error=excluded.error,
        counts_json=CASE WHEN ? THEN excluded.counts_json ELSE inventory_history_sync.counts_json END""",
        (status,last_attempt_at,last_success_at,error,_json(counts or {}),int(counts is not None)))


def get_source(conn) -> dict:
    row = conn.execute("SELECT * FROM inventory_history_sync WHERE id=1").fetchone()
    data = dict(row) if row else {}
    last = data.get("last_success_at")
    stale = False
    if last:
        try:
            stale = (datetime.now(timezone.utc) - datetime.fromisoformat(last.replace("Z", "+00:00"))).total_seconds() > REFRESH_SECONDS * 2
        except (ValueError, TypeError):
            stale = True
    status = "not_connected" if not last else ("stale" if stale or data.get("status") != "connected" else "connected")
    return {"status": status, "last_attempt_at": data.get("last_attempt_at"), "last_success_at": last,
            "error": data.get("error"), "counts": json.loads(data.get("counts_json") or "{}"),
            "sheet_url": SHEET_URL, "refresh_interval_seconds": REFRESH_SECONDS, "can_refresh": False}


def _group_filter(conn, search: str = "", recorded_from: str | None = None, recorded_to: str | None = None):
    terms, params = [], []
    search = search.strip()
    if search:
        exact = conn.execute("SELECT 1 FROM inventory_history_groups WHERE style=? COLLATE NOCASE LIMIT 1", (search,)).fetchone()
        if exact:
            terms.append("style=? COLLATE NOCASE")
            params.append(search)
        else:
            terms.append("style LIKE ? ESCAPE '\\'")
            params.append(search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%")
    if recorded_from:
        terms.append("recorded_date>=?")
        params.append(recorded_from)
    if recorded_to:
        terms.append("recorded_date<=?")
        params.append(recorded_to)
    return " WHERE " + " AND ".join(terms) if terms else "", params


def list_groups(conn, *, search: str = "", recorded_from: str | None = None, recorded_to: str | None = None,
                page: int = 1, page_size: int = 25) -> dict:
    where, params = _group_filter(conn, search, recorded_from, recorded_to)
    summary = conn.execute("SELECT COUNT(*) total,COUNT(DISTINCT NULLIF(style,'')) styles,COALESCE(SUM(log_entry_count),0) log_entries,MAX(recorded_date) latest_recorded_date FROM inventory_history_groups" + where, params).fetchone()
    items = [json.loads(row[0]) for row in conn.execute("SELECT payload_json FROM inventory_history_groups" + where + " ORDER BY recorded_date DESC,style,id LIMIT ? OFFSET ?", (*params,page_size,(page-1)*page_size))]
    return {"items": items, "total": summary["total"], "page": page, "page_size": page_size,
            "summary": {k: summary[k] for k in ("styles","log_entries","latest_recorded_date")}, "source": get_source(conn)}


def variant_history(conn, style: str, *, sku: str = "", page: int = 1, page_size: int = 25) -> dict:
    where = " WHERE current=1 AND style=? COLLATE NOCASE"
    params = [style]
    if sku:
        where += " AND sku=?"
        params.append(sku)
    total = conn.execute("SELECT COUNT(*) FROM inventory_history_events" + where, params).fetchone()[0]
    items = [json.loads(row[0]) for row in conn.execute("SELECT payload_json FROM inventory_history_events" + where + " ORDER BY recorded_date DESC,sku,id LIMIT ? OFFSET ?", (*params,page_size,(page-1)*page_size))]
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def style_workspace(conn, style: str, group_id: str | None = None) -> dict:
    groups = [json.loads(row[0]) for row in conn.execute("SELECT payload_json FROM inventory_history_groups WHERE style=? COLLATE NOCASE ORDER BY recorded_date DESC,id LIMIT 20", (style,))]
    if not groups:
        raise LookupError("No inventory history was found for this style.")
    selected = None
    if group_id:
        row = conn.execute("SELECT payload_json FROM inventory_history_groups WHERE id=? AND style=? COLLATE NOCASE", (group_id,style)).fetchone()
        if not row:
            raise LookupError("That recorded source group is no longer in the current import.")
        selected = json.loads(row[0])
    history = variant_history(conn,style,page_size=10)
    variants = [r[0] for r in conn.execute("SELECT DISTINCT sku FROM inventory_history_events WHERE style=? COLLATE NOCASE AND current=1 ORDER BY sku", (style,))]
    return {"style": groups[0]["style"], "selected_group": selected or groups[0], "latest_groups": groups,
            "recent_entries": history["items"], "variant_skus": variants, "log_entry_count": history["total"], "source": get_source(conn)}


def _validated_references(conn, data: dict) -> tuple[list[dict], list[str]]:
    style, group_id = data["style"], data.get("group_id")
    if not group_id and not data.get("event_ids"):
        raise ValueError("Select the recorded source group or exact entries for this check.")
    where, params = "style=? COLLATE NOCASE AND current=1", [style]
    if group_id:
        where += " AND group_id=?"
        params.append(group_id)
    entries = [json.loads(r[0]) for r in conn.execute("SELECT payload_json FROM inventory_history_events WHERE " + where, params)]
    if not entries:
        raise ValueError("Select a current source group or variant from this style.")
    ids, skus = set(data.get("event_ids") or []), set(data.get("skus") or [])
    if ids - {r["id"] for r in entries} or skus - {r["sku"] for r in entries}:
        raise ValueError("The selected variants do not belong to this source group.")
    if ids:
        entries = [r for r in entries if r["id"] in ids]
    if skus:
        entries = [r for r in entries if r["sku"] in skus]
    if not entries:
        raise ValueError("Select at least one affected variant.")
    if len(entries) > 1000:
        raise ValueError("Select up to 1,000 affected entries for one check.")
    return entries, sorted({r["sku"] for r in entries})


def create_check(conn, data: dict, actor_id: int) -> int:
    request_key = f"{actor_id}:{data['request_id']}"
    request_hash = _hash({key: value for key,value in data.items() if key not in {"request_id","_product_identity"}})
    existing = conn.execute("SELECT work_order_id,request_hash FROM inventory_history_checks WHERE request_key=?", (request_key,)).fetchone()
    if existing:
        if existing["request_hash"] != request_hash:
            raise ValueError("This save request was already used for different check details.")
        return existing["work_order_id"]
    entries, skus = _validated_references(conn,data)
    product_identity = data.get("_product_identity")
    if product_identity:
        product_identity = {**product_identity,"variants":[variant for variant in product_identity["variants"] if variant["sku"] in skus]}
    origin = safe_origin_url(data.get("origin_url"))
    stamp = now_iso()
    work_id = conn.execute("""INSERT INTO work_orders(title,description,status,priority,assigned_to,created_by,created_at,updated_at,imported_from)
        VALUES (?,?,'open','medium',?,?,?,?, 'inventory_history')""",
        (f"Inventory check: {data['style']}",data["description"],data["assignee_id"],actor_id,stamp,stamp)).lastrowid
    conn.execute("UPDATE work_orders SET display_id=? WHERE sqlid=?", (f"WO-{work_id:03d}",work_id))
    conn.execute("INSERT INTO work_order_assignees(work_order_id,user_id) VALUES (?,?)", (work_id,data["assignee_id"]))
    conn.execute("""INSERT INTO inventory_history_checks
        (work_order_id,request_key,request_hash,style,group_id,event_ids_json,skus_json,source_snapshot_json,product_identity_json,destination,internal_note,origin_url,created_by,updated_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (work_id,request_key,request_hash,entries[0]["style"],data.get("group_id"),_json([r["id"] for r in entries]),_json(skus),
         _json(entries),_json(product_identity),data["destination"],data.get("note", ""),origin,actor_id,actor_id,stamp,stamp))
    conn.execute("INSERT INTO work_order_activity(work_order_id,user_id,action,timestamp) VALUES (?,?,'Inventory history check created',?)", (work_id,actor_id,stamp))
    return work_id


CHECK_SELECT = """SELECT c.*,w.description,w.status,w.assigned_to assignee_id,w.department_id,
    w.created_by work_created_by,w.is_archived FROM inventory_history_checks c
    JOIN work_orders w ON w.sqlid=c.work_order_id"""


def check_candidates(conn, *, style: str = "", status: str = "all", group_ids: list[str] | None = None) -> list[dict]:
    where, params = ["w.is_archived=0"], []
    if style:
        where.append("c.style=? COLLATE NOCASE")
        params.append(style)
    if status == "open":
        where.append("w.status!='completed'")
    elif status == "completed":
        where.append("w.status='completed'")
    if group_ids is not None:
        if not group_ids:
            return []
        where.append(f"c.group_id IN ({','.join('?' for _ in group_ids)})")
        params.extend(group_ids)
    sql = """SELECT c.work_order_id,w.created_by,w.department_id,
        GROUP_CONCAT(a.user_id) assignee_ids FROM inventory_history_checks c
        JOIN work_orders w ON w.sqlid=c.work_order_id
        LEFT JOIN work_order_assignees a ON a.work_order_id=w.sqlid WHERE """
    return [dict(row) for row in conn.execute(sql + " AND ".join(where) + " GROUP BY c.work_order_id",params)]


def check_rows(conn, ids: list[int], *, page: int = 1, page_size: int = 25, latest_per_group: bool = False) -> list[dict]:
    if not ids:
        return []
    if latest_per_group:
        sql = """WITH ranked AS (SELECT work_order_id,ROW_NUMBER() OVER(PARTITION BY group_id ORDER BY updated_at DESC,work_order_id DESC) position
            FROM inventory_history_checks WHERE work_order_id IN (SELECT value FROM json_each(?))) """ + CHECK_SELECT + " WHERE c.work_order_id IN (SELECT work_order_id FROM ranked WHERE position=1) ORDER BY c.updated_at DESC,c.work_order_id DESC LIMIT ? OFFSET ?"
    else:
        sql = CHECK_SELECT + " WHERE c.work_order_id IN (SELECT value FROM json_each(?)) ORDER BY c.updated_at DESC,c.work_order_id DESC LIMIT ? OFFSET ?"
    return [dict(row) for row in conn.execute(sql,(_json(ids),page_size,(page-1)*page_size))]


def get_check(conn, check_id: int) -> dict:
    row = conn.execute(CHECK_SELECT + " WHERE c.work_order_id=?", (check_id,)).fetchone()
    if not row:
        raise LookupError("This inventory check could not be found.")
    return dict(row)


def update_check(conn, check_id: int, data: dict, actor_id: int) -> None:
    current = get_check(conn,check_id)
    stamp = now_iso()
    updates, params = [], []
    for field,column in (("description","description"),("assignee_id","assigned_to"),("status","status")):
        if field in data:
            updates.append(f"{column}=?")
            params.append(data[field])
    if "status" in data:
        updates.append("completed_at=?")
        params.append(stamp if data["status"] == "completed" else None)
    if updates:
        conn.execute("UPDATE work_orders SET " + ",".join(updates) + ",updated_at=? WHERE sqlid=?",(*params,stamp,check_id))
    if "assignee_id" in data:
        conn.execute("DELETE FROM work_order_assignees WHERE work_order_id=?", (check_id,))
        conn.execute("INSERT INTO work_order_assignees(work_order_id,user_id) VALUES (?,?)", (check_id,data["assignee_id"]))
    conn.execute("UPDATE inventory_history_checks SET destination=?,internal_note=?,updated_by=?,updated_at=? WHERE work_order_id=?",
                 (data.get("destination",current["destination"]),data.get("note",current["internal_note"]),actor_id,stamp,check_id))
    conn.execute("INSERT INTO work_order_activity(work_order_id,user_id,action,timestamp) VALUES (?,?,'Inventory history check updated',?)",(check_id,actor_id,stamp))
