"""
shipstation_issues_service.py

Fetches ShipStation order issues using 4 parallel strategies:

Strategy 1: label_purchased + tag="Out of Stock Item"
  → Out of Stock — Since Monday / Last 7 Days / Older Than 7 Days
  → All time, ~85 records, ~12 pages

Strategy 2: on_hold status
  → On Hold (manual) / Inventory-Related Hold
  → All currently open, ~62 records

Strategy 3: pending status
  → Pending Label Purchase
  → All currently pending, ~126 records

Strategy 4: label_purchased sorted by modifiedAt DESC (recent pages only)
  → Label Created but No Movement / Shipment Stalled / Shipment Critical
  → Samples most recent 5000 records, checks tracking events
  → Timeline: last 30–60 days (limited by what's recently modified)

NOT FETCHABLE from V2:
  → awaiting_shipment orders (~80 in CSV) — V2 API returns 0 for this filter

All strategies run in parallel. Each page saved to DB immediately.
Shopify inventory checks run in 10 parallel threads for OOS issues.
"""
from __future__ import annotations

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from typing import Any

import requests

from database import get_db
from config import settings

log = logging.getLogger(__name__)

API_KEY = settings.SHIPSTATION_API_KEY
BASE    = "https://api.shipstation.com/v2"
H       = {"API-Key": API_KEY, "Content-Type": "application/json"}

# Issue type labels (match CSV exactly)
T_NO_MOVEMENT              = "Label Created but No Movement"
T_STALLED                  = "Shipment Stalled"
T_CRITICAL                 = "Shipment Critical"
T_PENDING                  = "Pending Label Purchase"
T_ON_HOLD                  = "On Hold"
T_INV_HOLD                 = "Inventory-Related Hold"
T_OOS                       = "Out of Stock"
T_OOS_MONDAY                = "Out of Stock — Since Monday"
T_OOS_7D                    = "Out of Stock — Last 7 Days"
T_OOS_OLD                   = "Out of Stock — Older Than 7 Days"
T_INV_HOLD_7D              = "Inventory-Related Hold — Last 7 Days"
T_INV_HOLD_OLD             = "Inventory-Related Hold — Older Than 7 Days"

OOS_TYPES = {T_OOS, T_INV_HOLD}


# ── API helpers ──────────────────────────────────────────────────────────────

class ShipStationAPIError(RuntimeError):
    """Sanitized upstream failure; never include credentials or response bodies."""


def _get(path: str, params: dict = None, timeout: int = 20, *, strict: bool = False) -> dict:
    failure = "request failed"
    for attempt in range(3):
        try:
            r = requests.get(f"{BASE}{path}", headers=H, params=params, timeout=timeout)
            if r.status_code == 429:
                failure = "rate limited (HTTP 429)"
                try:
                    delay = min(max(float(r.headers.get("Retry-After", 2)), 0), 30)
                except (TypeError, ValueError):
                    delay = 2
                time.sleep(delay)
                continue
            failure = f"HTTP {r.status_code}"
            r.raise_for_status()
            result = r.json()
            if not isinstance(result, dict):
                raise ValueError("Unexpected response shape")
            return result
        except Exception as e:
            if not isinstance(e, requests.HTTPError):
                failure = type(e).__name__
            if attempt == 2:
                log.warning("[SS] %s failed: %s", path, failure)
                if strict:
                    raise ShipStationAPIError(failure) from e
                return {}
            time.sleep(1)
    if strict:
        raise ShipStationAPIError(failure)
    return {}


def _get_detail(sid: str) -> dict:
    return _get(f"/shipments/{sid}", timeout=10)


# ── Date helpers ─────────────────────────────────────────────────────────────

def _age(d: dict, now: datetime) -> int:
    for field in ["created_at", "ship_date", "modified_at"]:
        v = d.get(field)
        if v:
            try:
                c = datetime.fromisoformat(v.replace("Z", "+00:00"))
                return max((now - c).days, 0)
            except Exception:
                pass
    return 0


def _bucket_oos(d: dict, age: int, now: datetime) -> str:
    return T_OOS


def _tags(d: dict) -> list[str]:
    return [t.get("name", "") for t in (d.get("tags") or [])]


def _has_oos(tags: list[str]) -> bool:
    return "Out of Stock Item" in tags


# ── Shopify inventory enrichment ─────────────────────────────────────────────

def _enrich_shopify(issues: list[dict]) -> None:
    oos = [x for x in issues if x["issue_type"] in OOS_TYPES and x.get("sku")]
    if not oos:
        return
    unique_skus = list({x["sku"] for x in oos})
    try:
        from services.shopify_service import get_valid_token
        with get_db() as conn:
            cred = conn.execute(
                "SELECT shop_domain, api_version FROM store_credentials WHERE store_name='tdo'"
            ).fetchone()
        if not cred:
            return
        token = get_valid_token("tdo")
        base  = f"https://{cred['shop_domain']}/admin/api/{cred['api_version']}"

        def _check(sku: str) -> tuple[str, int | None]:
            try:
                r = requests.get(f"{base}/variants.json",
                    headers={"X-Shopify-Access-Token": token},
                    params={"sku": sku, "fields": "sku,inventory_quantity"},
                    timeout=6)
                if r.status_code == 200:
                    vs = r.json().get("variants", [])
                    return sku, sum(v.get("inventory_quantity", 0) for v in vs)
            except Exception:
                pass
            return sku, None

        sku_inv: dict[str, int] = {}
        with ThreadPoolExecutor(max_workers=10) as pool:
            for sku, inv in pool.map(_check, unique_skus):
                if inv is not None:
                    sku_inv[sku] = inv

        for issue in oos:
            sku = issue["sku"]
            if sku in sku_inv:
                issue["diagnosis"] = (
                    f"SKU {sku} is currently at {sku_inv[sku]} available in Shopify."
                )
    except Exception as e:
        log.warning("[SSIssues] Shopify enrichment failed: %s", e)


# ── DB helpers ───────────────────────────────────────────────────────────────

def _ensure_table() -> None:
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS shipstation_order_issues (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_number TEXT NOT NULL,
                issue_type TEXT NOT NULL,
                issue_bucket TEXT,
                sku TEXT,
                item_name TEXT,
                diagnosis TEXT,
                tags TEXT,
                tracking_status TEXT,
                last_tracking TEXT,
                age_days INTEGER DEFAULT 0,
                created_at TEXT,
                synced_at TEXT DEFAULT (datetime('now')),
                UNIQUE(order_number, issue_type)
            )
        """)
        conn.commit()


def _flush(issues: list[dict]) -> int:
    if not issues:
        return 0
    with get_db() as conn:
        conn.executemany("""
            INSERT INTO shipstation_order_issues
                (order_number, issue_type, issue_bucket, sku, item_name,
                 diagnosis, tags, tracking_status, last_tracking, age_days,
                 created_at, synced_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
            ON CONFLICT(order_number, issue_type) DO UPDATE SET
                issue_bucket    = excluded.issue_bucket,
                sku             = excluded.sku,
                diagnosis       = excluded.diagnosis,
                tags            = excluded.tags,
                tracking_status = excluded.tracking_status,
                last_tracking   = excluded.last_tracking,
                age_days        = excluded.age_days,
                synced_at       = excluded.synced_at
        """, [(
            x["order_number"], x["issue_type"], x["issue_bucket"],
            x["sku"], x["item_name"], x["diagnosis"], x["tags"],
            x["tracking_status"], x["last_tracking"], x["age_days"], x["created_at"],
        ) for x in issues])
        conn.commit()
    return len(issues)


def _make_issue(order_num: str, itype: str, bucket: str, detail: dict,
                age: int, diag: str, tracking_status: str = None,
                last_tracking: str = None) -> dict:
    items = detail.get("items") or []
    sku   = items[0].get("sku", "") if items else ""
    name  = (items[0].get("name", "") if items else "")[:200]
    tags  = "; ".join(_tags(detail))
    return {
        "order_number":    order_num,
        "issue_type":      itype,
        "issue_bucket":    bucket,
        "sku":             sku,
        "item_name":       name,
        "diagnosis":       diag,
        "tags":            tags,
        "tracking_status": tracking_status,
        "last_tracking":   (last_tracking or "")[:300],
        "age_days":        age,
        "created_at":      detail.get("created_at") or detail.get("ship_date"),
    }


# ── Strategy 1: OOS tag ──────────────────────────────────────────────────────

def _fetch_oos(now: datetime, emit, total_ref: list[int]) -> int:
    T_OOS_MONDAY = "Out of Stock — Since Monday"
    T_OOS_7D = "Out of Stock — Last 7 Days"
    T_OOS_OLD = "Out of Stock — Older Than 7 Days"
    emit("Strategy 1: Fetching OOS-tagged shipments (label_purchased + OOS tag)...", 5, 0)
    page, saved = 1, 0
    while True:
        data  = _get("/shipments", {"shipment_status": "label_purchased",
                                    "tag": "Out of Stock Item",
                                    "page": page, "pageSize": 500})
        ships = data.get("shipments", [])
        if not ships:
            break

        # Fetch details in parallel
        sids = [s["shipment_id"] for s in ships]
        details = {}
        with ThreadPoolExecutor(max_workers=20) as pool:
            for sid, d in zip(sids, pool.map(_get_detail, sids)):
                details[sid] = d

        batch: list[dict] = []
        for s in ships:
            d   = details.get(s["shipment_id"], s)
            age = _age(d, now)
            t   = _tags(d)
            order_num = s.get("shipment_number") or s["shipment_id"]
            bucket = _bucket_oos(d, age, now)
            itype  = (T_OOS_MONDAY if bucket == T_OOS_MONDAY
                      else T_OOS_7D if age <= 7 else T_OOS_OLD)
            diag = "ShipStation has the Out of Stock Item tag."
            batch.append(_make_issue(order_num, itype, bucket, d, age, diag))

        _enrich_shopify(batch)
        n = _flush(batch)
        saved += n
        total_ref[0] += n
        emit(f"OOS: {total_ref[0]} saved...", 10 + min(page * 2, 20), total_ref[0])

        if len(ships) < 500:
            break
        page += 1
        time.sleep(0.2)

    emit(f"OOS done — {saved} issues", 25, total_ref[0])
    return saved


# ── Strategy 2: on_hold ──────────────────────────────────────────────────────

def _fetch_on_hold(now: datetime, emit, total_ref: list[int]) -> int:
    T_INV_HOLD_7D = "Inventory-Related Hold — Last 7 Days"
    T_INV_HOLD_OLD = "Inventory-Related Hold — Older Than 7 Days"
    T_ON_HOLD = "On Hold"
    emit("Strategy 2: Fetching on_hold orders...", 26, total_ref[0])
    page, saved = 1, 0
    while True:
        data  = _get("/shipments", {"shipment_status": "on_hold",
                                    "page": page, "pageSize": 500})
        ships = data.get("shipments", [])
        if not ships:
            break

        sids = [s["shipment_id"] for s in ships]
        details = {}
        with ThreadPoolExecutor(max_workers=20) as pool:
            for sid, d in zip(sids, pool.map(_get_detail, sids)):
                details[sid] = d

        batch: list[dict] = []
        for s in ships:
            d   = details.get(s["shipment_id"], s)
            age = _age(d, now)
            t   = _tags(d)
            order_num = s.get("shipment_number") or s["shipment_id"]
            is_oos = _has_oos(t)
            if is_oos:
                itype  = T_INV_HOLD_7D if age <= 7 else T_INV_HOLD_OLD
                bucket = "Last 7 Days" if age <= 7 else "Older Than 7 Days"
                diag   = "ShipStation has the Out of Stock Item tag."
            else:
                itype  = T_ON_HOLD
                bucket = "Last 7 Days" if age <= 7 else "Older Than 7 Days"
                tag_str = ", ".join(t) if t else "no tags"
                diag   = f"Order is on hold. Tags: {tag_str}. Needs manual release or review."
            batch.append(_make_issue(order_num, itype, bucket, d, age, diag))

        _enrich_shopify(batch)
        n = _flush(batch)
        saved += n
        total_ref[0] += n
        emit(f"On Hold: {total_ref[0]} saved...", 30 + min(page * 2, 10), total_ref[0])

        if len(ships) < 500:
            break
        page += 1
        time.sleep(0.2)

    emit(f"On Hold done — {saved} issues", 40, total_ref[0])
    return saved


# ── Strategy 3: pending ──────────────────────────────────────────────────────

def _fetch_pending(now: datetime, emit, total_ref: list[int]) -> int:
    T_OOS_MONDAY = "Out of Stock — Since Monday"
    T_OOS_7D = "Out of Stock — Last 7 Days"
    T_OOS_OLD = "Out of Stock — Older Than 7 Days"
    T_PENDING = "Pending Label Purchase"
    emit("Strategy 3: Fetching pending orders...", 41, total_ref[0])
    page, saved = 1, 0
    while True:
        data  = _get("/shipments", {"shipment_status": "pending",
                                    "page": page, "pageSize": 500})
        ships = data.get("shipments", [])
        if not ships:
            break

        sids = [s["shipment_id"] for s in ships]
        details = {}
        with ThreadPoolExecutor(max_workers=20) as pool:
            for sid, d in zip(sids, pool.map(_get_detail, sids)):
                details[sid] = d

        batch: list[dict] = []
        for s in ships:
            d   = details.get(s["shipment_id"], s)
            age = _age(d, now)
            t   = _tags(d)
            order_num = s.get("shipment_number") or s["shipment_id"]
            is_oos = _has_oos(t)
            if is_oos:
                bucket = T_OOS_MONDAY if _age(d, now) == 0 else (T_OOS_7D if age <= 7 else T_OOS_OLD)
                itype  = bucket
                diag   = "ShipStation has the Out of Stock Item tag."
            else:
                itype  = T_PENDING
                bucket = "Last 7 Days" if age <= 7 else "Older Than 7 Days"
                diag   = "Order is pending — no label created yet."
            batch.append(_make_issue(order_num, itype, bucket, d, age, diag))

        _enrich_shopify(batch)
        n = _flush(batch)
        saved += n
        total_ref[0] += n
        emit(f"Pending: {total_ref[0]} saved...", 45 + min(page * 2, 10), total_ref[0])

        if len(ships) < 500:
            break
        page += 1
        time.sleep(0.2)

    emit(f"Pending done — {saved} issues", 55, total_ref[0])
    return saved


# ── Strategy 4: label_purchased recent → tracking check ─────────────────────

def _fetch_label_tracking(now: datetime, emit, total_ref: list[int],
                          max_pages: int = 10) -> int:
    """
    Fetch most recently modified label_purchased shipments.
    Check tracking events to classify as:
      - Label Created but No Movement (no events, age ≥ 2d)
      - Shipment Stalled (has events, last event ≥ 3d ago)
      - Shipment Critical (last event contains exception/investigation keywords)

    max_pages=10 → samples ~5,000 most recent records.
    Timeline: typically covers last 30–60 days depending on volume.
    """
    T_CRITICAL = "Shipment Critical"
    T_STALLED = "Shipment Stalled"
    T_NO_MOVEMENT = "Label Created but No Movement"
    emit(f"Strategy 4: Fetching recent label_purchased (last {max_pages} pages) for tracking issues...",
         56, total_ref[0])

    CRITICAL_KEYWORDS = [
        "investigation", "exception", "attempted delivery",
        "delivery notice", "alert", "undeliverable",
    ]

    page, saved = 1, 0
    oldest_seen = 0  # track how far back we went

    while page <= max_pages:
        data  = _get("/shipments", {"shipment_status": "label_purchased",
                                    "sortBy": "modifiedAt", "sortDir": "DESC",
                                    "page": page, "pageSize": 500})
        ships = data.get("shipments", [])
        if not ships:
            break

        # Fetch details in parallel
        sids = [s["shipment_id"] for s in ships]
        details = {}
        with ThreadPoolExecutor(max_workers=20) as pool:
            for sid, d in zip(sids, pool.map(_get_detail, sids)):
                details[sid] = d

        batch: list[dict] = []
        for s in ships:
            d      = details.get(s["shipment_id"], s)
            age    = _age(d, now)
            oldest_seen = max(oldest_seen, age)
            order_num = s.get("shipment_number") or s["shipment_id"]

            # Skip if already classified as OOS (strategy 1 covers those)
            t = _tags(d)
            if _has_oos(t):
                continue

            events      = d.get("tracking_events") or []
            last_ev_str = ""
            days_since_last = 999

            if events:
                last_ev     = events[-1]
                last_ev_str = (last_ev.get("description") or
                               last_ev.get("status_code") or "")
                occurred    = last_ev.get("occurred_at") or last_ev.get("timestamp")
                if occurred:
                    try:
                        ev_dt = datetime.fromisoformat(occurred.replace("Z", "+00:00"))
                        days_since_last = (now - ev_dt).days
                    except Exception:
                        pass

            # Classify
            ev_lower = last_ev_str.lower()
            if any(kw in ev_lower for kw in CRITICAL_KEYWORDS):
                itype  = T_CRITICAL
                bucket = "Last 7 Days" if age <= 7 else "Older Than 7 Days"
                diag   = f"Carrier tracking shows critical. Latest: '{last_ev_str}'."
            elif events and days_since_last >= 3:
                itype  = T_STALLED
                bucket = "Last 7 Days" if age <= 7 else "Older Than 7 Days"
                diag   = (f"Shipment stalled — last tracking update {days_since_last}d ago. "
                          f"Latest: '{last_ev_str}'.")
            elif not events and age >= 2:
                itype  = T_NO_MOVEMENT
                bucket = "Last 7 Days" if age <= 7 else "Older Than 7 Days"
                diag   = ("Label created but carrier has not received the package yet. "
                          "Shipper created a label — UPS/carrier has not scanned it.")
            else:
                continue  # normal / too recent to flag

            batch.append(_make_issue(
                order_num, itype, bucket, d, age, diag,
                tracking_status="critical" if itype == T_CRITICAL else
                                "stalled" if itype == T_STALLED else "no_movement",
                last_tracking=last_ev_str,
            ))

        if batch:
            n = _flush(batch)
            saved += n
            total_ref[0] += n

        emit(
            f"Tracking (page {page}/{max_pages}): {total_ref[0]} saved | "
            f"oldest seen: {oldest_seen}d ago...",
            55 + int(page / max_pages * 35),
            total_ref[0],
        )

        if len(ships) < 500:
            break
        page += 1
        time.sleep(0.15)

    emit(f"Tracking done — {saved} issues | covered up to {oldest_seen}d ago",
         90, total_ref[0])
    log.info("[SSIssues] Strategy 4 done: saved=%d oldest=%dd", saved, oldest_seen)
    return saved


# ── Sheet sync (Exceptions spreadsheet) ────────────────────────────────────────

def sync_exceptions_from_sheet() -> dict:
    """
    Read the Shopify & ShipStation Exception Audit sheet and upsert
    into shipstation_order_issues. Fills in issue types that ShipStation
    V2 API cannot fetch (Shipment Stalled, Inventory-Related Hold, etc.).
    Returns { inserted, updated, total_rows, errors }.
    """
    from services.sheets import read_sheet_as_dicts
    from config import settings
    import re

    sid = settings.SHIPSTATION_ISSUES_SHEET_ID or settings.SHIPSTATION_EXCEPTIONS_SHEET_ID

    tab = None
    if settings.SHIPSTATION_ISSUES_SHEET_GID is not None:
        from services.sheets import get_sheet_title_by_gid
        tab = get_sheet_title_by_gid(sid, settings.SHIPSTATION_ISSUES_SHEET_GID)

    if not tab:
        tab = settings.SHIPSTATION_EXCEPTIONS_SHEET_TAB or "Exceptions"

    if not sid:
        return {"inserted": 0, "updated": 0, "total_rows": 0, "errors": "No sheet ID configured"}

    headers, rows = read_sheet_as_dicts(sid, tab)
    if not rows:
        return {"inserted": 0, "updated": 0, "total_rows": 0, "errors": "Sheet empty or not found"}

    log.info("[SSIssues] Sheet sync: %d rows from %s / %s", len(rows), sid, tab)
    _ensure_table()

    # Map column names from sheet
    COL_ORDER    = "Shopify Order #"
    COL_TYPE     = "Issue Type"
    COL_DIAG     = "AI Root Cause Diagnosis"
    COL_AGE      = "Time Pending"
    COL_STORE    = "Source Store (TDO/WDO/KOS/IA)"
    COL_STATUS   = "ShipStation Status"
    COL_TAGS     = "Order Tags"
    COL_TS       = "Timestamp"
    COL_ITEMS    = "Order Items"
    COL_SHIPPING = "Requested Shipping Service"

    def parse_age(val: str) -> int:
        m = re.search(r"(\d+)", str(val))
        return int(m.group(1)) if m else 0

    def extract_sku(val: str) -> str:
        # Order Items might contain "SKU: XXX" or just a list
        if not val:
            return ""
        return str(val).split(",")[0].strip()[:100]

    batch: list[dict] = []
    for row in rows:
        order_num = str(row.get(COL_ORDER, "")).strip()
        issue_typ = str(row.get(COL_TYPE, "")).strip()
        if not order_num or not issue_typ:
            continue

        diag    = str(row.get(COL_DIAG, "") or "")[:500]
        age     = parse_age(str(row.get(COL_AGE, "") or ""))
        store   = str(row.get(COL_STORE, "") or "")[:10]
        status  = str(row.get(COL_STATUS, "") or "")[:50]
        ts      = str(row.get(COL_TS, "") or "")[:30]
        tags    = str(row.get(COL_TAGS, "") or "")[:300]
        items   = str(row.get(COL_ITEMS, "") or "")
        sku     = extract_sku(items)

        # Derive bucket from issue type
        bucket = ""
        if "Out of Stock" in issue_typ:
            bucket = "oos"
        elif "Inventory" in issue_typ:
            bucket = "inventory_hold"
        elif issue_typ == "On Hold":
            bucket = "on_hold"
        elif issue_typ == "Pending Label Purchase":
            bucket = "pending"
        elif "Stalled" in issue_typ or "Critical" in issue_typ:
            bucket = "tracking"
        elif "No Movement" in issue_typ:
            bucket = "no_movement"

        batch.append({
            "order_number":    order_num,
            "issue_type":      issue_typ,
            "issue_bucket":    bucket,
            "sku":             sku,
            "item_name":       "",
            "diagnosis":       diag,
            "tags":            tags,
            "tracking_status": status,
            "last_tracking":   "",
            "age_days":        age,
            "created_at":      ts,
        })

    inserted = _flush(batch)
    log.info("[SSIssues] Sheet sync done: %d rows upserted", inserted)

    return {
        "inserted": inserted,
        "total_rows": len(rows),
    }


# ── Main sync ─────────────────────────────────────────────────────────────────

def sync_shipstation_issues(progress_cb=None) -> dict[str, Any]:
    """
    Run all 4 strategies sequentially, saving to DB after each page.
    Returns summary dict.
    """
    _ensure_table()
    now         = datetime.now(timezone.utc)
    total_ref   = [0]   # mutable so sub-functions can update it

    def emit(step: str, pct: int, saved: int = 0):
        log.info("[SSIssues] %s (%d%%) saved=%d", step, pct, saved)
        if progress_cb:
            progress_cb(step, pct, saved)

    emit("Starting ShipStation issues sync (5 strategies)...", 2, 0)

    _fetch_oos(now, emit, total_ref)
    _fetch_on_hold(now, emit, total_ref)
    _fetch_pending(now, emit, total_ref)
    _fetch_label_tracking(now, emit, total_ref, max_pages=10)

    # Strategy 5: Exceptions sheet (fills types V2 API can't fetch)
    try:
        sheet_result = sync_exceptions_from_sheet()
        total_ref[0] += sheet_result["inserted"]
        emit(f"Exceptions sheet: {sheet_result['inserted']} rows upserted", 95, total_ref[0])
    except Exception as e:
        log.warning("[SSIssues] Sheet sync failed: %s", e)
        emit(f"Exceptions sheet error: {e}", 95, total_ref[0])

    emit(f"All done — {total_ref[0]} issues in DB", 100, total_ref[0])

    with get_db() as conn:
        counts = conn.execute("""
            SELECT issue_type, COUNT(*) c
            FROM shipstation_order_issues
            GROUP BY issue_type ORDER BY c DESC
        """).fetchall()
        oldest = conn.execute(
            "SELECT MAX(age_days) m FROM shipstation_order_issues"
        ).fetchone()["m"] or 0

    return {
        "total_issues": total_ref[0],
        "oldest_issue_days": oldest,
        "by_type": {r["issue_type"]: r["c"] for r in counts},
    }


# ── Overview query ────────────────────────────────────────────────────────────

def get_issues_overview(
    days: int | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict[str, Any]:
    """Return aggregated issue counts for the given time window."""
    T_OOS_MONDAY = "Out of Stock — Since Monday"
    T_OOS_7D = "Out of Stock — Last 7 Days"
    T_OOS_OLD = "Out of Stock — Older Than 7 Days"
    T_INV_HOLD_7D = "Inventory-Related Hold — Last 7 Days"
    T_INV_HOLD_OLD = "Inventory-Related Hold — Older Than 7 Days"
    T_CRITICAL = "Shipment Critical"
    T_STALLED = "Shipment Stalled"
    conds: list[str] = []
    params: list[Any] = []

    if start_date:
        conds.append("date(created_at) >= ?")
        params.append(start_date)
    if end_date:
        conds.append("date(created_at) <= ?")
        params.append(end_date)
    if days and not start_date and not end_date:
        conds.append("datetime(created_at) >= datetime('now', ?)")
        params.append(f"-{days} days")

    where = f"WHERE {' AND '.join(conds)}" if conds else ""

    OOS_LIST  = [T_OOS_MONDAY, T_OOS_7D, T_OOS_OLD, T_INV_HOLD_7D, T_INV_HOLD_OLD]
    CRIT_LIST = [T_CRITICAL, T_STALLED]

    with get_db() as conn:
        last_synced = conn.execute(
            "SELECT MAX(synced_at) l FROM shipstation_order_issues"
        ).fetchone()["l"]

        total = conn.execute(
            f"SELECT COUNT(*) c FROM shipstation_order_issues {where}", params
        ).fetchone()["c"]

        by_type = conn.execute(
            f"SELECT issue_type, COUNT(*) c FROM shipstation_order_issues {where} "
            "GROUP BY issue_type ORDER BY c DESC", params
        ).fetchall()

        oldest = conn.execute(
            f"SELECT MAX(age_days) m FROM shipstation_order_issues {where}", params
        ).fetchone()["m"] or 0

        oos_qs  = " AND ".join(conds + [f"issue_type IN ({','.join(['?']*len(OOS_LIST))})",
                                        "sku IS NOT NULL", "sku != ''"])
        top_oos = conn.execute(
            f"SELECT sku, COUNT(*) c, MIN(diagnosis) diag "
            f"FROM shipstation_order_issues WHERE {oos_qs} "
            "GROUP BY sku ORDER BY c DESC LIMIT 10",
            params + OOS_LIST
        ).fetchall()

        crit_qs  = " AND ".join(conds + [f"issue_type IN ({','.join(['?']*len(CRIT_LIST))})"])
        critical = conn.execute(
            f"SELECT order_number, sku, issue_type, issue_bucket, diagnosis, age_days, last_tracking "
            f"FROM shipstation_order_issues WHERE {crit_qs} "
            "ORDER BY age_days DESC LIMIT 15",
            params + CRIT_LIST
        ).fetchall()

    return {
        "total_issues":       total,
        "last_synced":        last_synced,
        "oldest_issue_days":  oldest,
        "window":             {"days": days, "start_date": start_date, "end_date": end_date},
        "by_type":            [{"issue_type": r["issue_type"], "count": r["c"]} for r in by_type],
        "top_oos_skus":       [{"sku": r["sku"], "orders": r["c"], "diagnosis": r["diag"]} for r in top_oos],
        "critical_shipments": [dict(r) for r in critical],
    }
