"""Durable GMC snapshots. HTTP reads never contact Google; only this job does."""
import json
import logging
import os
import time
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from database import get_db
from services.gmc_status_summary import _gmc_approval_status, _gmc_bucket_from_statuses, _new_gmc_bucket, _product_id_from_gmc_id
from services.merchant_product_status import build_product_details, iter_product_status_pages, fetch_product_statuses
from services.gmc_country_view import country_details, country_summaries, empty_summary, statuses_from_details

logger = logging.getLogger(__name__)
INTERVAL_SECONDS = 12 * 60 * 60
MAX_SCAN_OFFERS = 2_000_000
LEASE_SECONDS = 10 * 60
FEED_LABELS = ("US", "CA", "GB", "AU", "AE", "KW", "MX", "SA")


def merchant_id():
    return os.getenv("GMC_MERCHANT_ID", "7415956").strip()


def initialize():
    with get_db(write=True) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS gmc_sync_state (
            merchant_id TEXT PRIMARY KEY, active_run TEXT, owner TEXT, lease_until REAL,
            status TEXT NOT NULL DEFAULT 'pending', last_started_at TEXT,
            last_success_at TEXT, next_sync_at TEXT, last_error TEXT,
            scanned_offers INTEGER NOT NULL DEFAULT 0, saved_products INTEGER NOT NULL DEFAULT 0
        )""")
        conn.execute("""CREATE TABLE IF NOT EXISTS gmc_product_snapshots (
            run_id TEXT NOT NULL, merchant_id TEXT NOT NULL, product_id TEXT NOT NULL,
            synced_at TEXT NOT NULL, summary_json TEXT NOT NULL, details_json TEXT NOT NULL,
            PRIMARY KEY (run_id, product_id)
        )""")
        conn.execute("""CREATE TABLE IF NOT EXISTS gmc_sync_offer_stage (
            run_id TEXT NOT NULL, product_id TEXT NOT NULL, offer_id TEXT NOT NULL,
            status_json TEXT NOT NULL, PRIMARY KEY (run_id, offer_id)
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_gmc_offer_stage_product ON gmc_sync_offer_stage(run_id, product_id)")
        conn.execute("INSERT OR IGNORE INTO gmc_sync_state(merchant_id) VALUES (?)", (merchant_id(),))


def _state(conn):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gmc_sync_state'").fetchone():
        return None
    row = conn.execute("SELECT * FROM gmc_sync_state WHERE merchant_id=?", (merchant_id(),)).fetchone()
    return dict(row) if row else None


def _metadata(state):
    state = state or {}
    synced = state.get("last_success_at")
    return {
        "source": "database", "interval_hours": 12, "status": state.get("status", "pending"),
        "last_synced_at": synced, "next_sync_at": state.get("next_sync_at"),
        "stale": not synced or datetime.now(timezone.utc) - datetime.fromisoformat(synced) >= timedelta(seconds=INTERVAL_SECONDS),
        "last_error": state.get("last_error"), "scanned_offers": state.get("scanned_offers", 0),
        "saved_products": state.get("saved_products", 0),
    }


def get_sync_status():
    with get_db() as conn:
        return _metadata(_state(conn))


def snapshot_revision():
    with get_db() as conn:
        state = _state(conn)
        if not state or not state["active_run"]:
            return None
        row = conn.execute("SELECT MAX(synced_at) FROM gmc_product_snapshots WHERE run_id=?", (state["active_run"],)).fetchone()
        return (state["active_run"], row[0])


def sync_product(product_id, country=None):
    """Explicit user sync: fetch this product only, then replace its saved snapshot."""
    from fastapi import HTTPException
    initialize()
    token_path = Path(__file__).resolve().parents[1] / "errorsheet" / "token.json"
    if not token_path.is_file():
        raise HTTPException(503, "GMC credentials are missing on this backend. Configure errorsheet/token.json.")
    with get_db() as conn:
        state = _state(conn)
        variants = [dict(row) for row in conn.execute(
            "SELECT variant_id, sku, title FROM product_variants WHERE CAST(product_id AS TEXT)=? AND UPPER(TRIM(store_name))='TDO'",
            (str(product_id),))]
    previous = read_product_details(product_id)
    targets = {f"online:en:{feed}:shopify_{feed}_{product_id}_{v['variant_id']}" for v in variants for feed in FEED_LABELS}
    if previous:
        targets.update(o["offer_id"] for o in previous["offers"])
        # Retain known variants even if the local variant import is behind.
        known = {str(v["variant_id"]) for v in variants}
        for offer in previous["offers"]:
            if offer["variant_id"] not in known:
                variants.append({k: offer.get(k, "") for k in ("variant_id", "sku", "title")})
                known.add(offer["variant_id"])
    if not targets:
        raise HTTPException(404, "No saved GMC offers or TDO variants are available for this product.")
    started = datetime.now(timezone.utc).isoformat()
    try:
        statuses = fetch_product_statuses(merchant_id(), token_path, sorted(targets))
    except Exception:
        logger.exception("Manual GMC sync failed for product %s", product_id)
        raise HTTPException(502, "Google GMC sync failed. Previous data was kept; check backend credentials and connectivity.")
    summary = _gmc_bucket_from_statuses(statuses).get(str(product_id), empty_summary())
    summary["gmc_snapshot_partial"] = False
    details = build_product_details(str(product_id), statuses, variants, sorted(targets), summary)
    details["fetched_at"] = started
    details["manual_sync"] = True
    summary["gmc_country_summaries"] = country_summaries(details, statuses)
    with get_db(write=True) as conn:
        current = _state(conn)
        run_id = current["active_run"] or uuid.uuid4().hex
        conn.execute("INSERT OR REPLACE INTO gmc_product_snapshots VALUES (?, ?, ?, ?, ?, ?)",
            (run_id, merchant_id(), str(product_id), started, json.dumps(summary), json.dumps(details)))
        if not current["active_run"]:
            conn.execute("UPDATE gmc_sync_state SET active_run=? WHERE merchant_id=?", (run_id, merchant_id()))
    return read_product_details(str(product_id), country)


def read_summaries(product_ids=None, country=None):
    with get_db() as conn:
        state = _state(conn)
        if not state or not state["active_run"]:
            return {}
        params = [country or "all"] * 4 + [merchant_id()]
        # Project issue text and affected countries without transferring offer occurrences.
        # Reading saved details also supports snapshots created before this column existed.
        sql = """SELECT p.product_id, p.summary_json, p.synced_at, p.run_id,
            (SELECT json_group_array(json_object(
                'code', json_extract(issue.value, '$.code'),
                'description', json_extract(issue.value, '$.description'),
                'detail', json_extract(issue.value, '$.detail'),
                'severity', json_extract(issue.value, '$.severity'),
                'countries', json((SELECT json_group_array(code) FROM (
                    SELECT DISTINCT market.value AS code
                    FROM json_each(issue.value, '$.occurrences') AS occurrence,
                        json_each(occurrence.value, '$.countries') AS market
                    WHERE market.type = 'text' AND market.value != ''
                        AND (? = 'all' OR market.value = ?)
                    ORDER BY code)))))
             FROM json_each(p.details_json, '$.issues') AS issue
             WHERE ? = 'all' OR EXISTS (
                SELECT 1 FROM json_each(issue.value, '$.occurrences') AS occurrence,
                    json_each(occurrence.value, '$.countries') AS market
                WHERE market.value = ?)) AS issue_details_json
            FROM gmc_product_snapshots p
            JOIN gmc_sync_state s ON p.run_id=s.active_run AND p.merchant_id=s.merchant_id
            WHERE s.merchant_id=?"""
        if product_ids is not None:
            ids = sorted(set(str(value) for value in product_ids))
            if not ids:
                return {}
            sql += " AND p.product_id IN (" + ",".join("?" for _ in ids) + ")"
            params.extend(ids)
        result = {}
        for row in conn.execute(sql, params).fetchall():
            summary = json.loads(row["summary_json"])
            if country and country != "all":
                views = summary.get("gmc_country_summaries")
                if views is None:
                    payload = conn.execute("SELECT details_json FROM gmc_product_snapshots WHERE run_id=? AND product_id=?", (row["run_id"], row["product_id"])).fetchone()
                    views = country_summaries(json.loads(payload["details_json"])) if payload else {}
                summary = views.get(country, empty_summary())
            # Recalculate saved snapshots too; a new Google sync is not required.
            summary["gmc_approval_status"] = _gmc_approval_status(summary)
            result[row["product_id"]] = {**summary, "gmc_synced_at": row["synced_at"],
                "gmc_issue_details": json.loads(row["issue_details_json"])}
        return result


def read_product_details(product_id, country=None):
    with get_db() as conn:
        # Join the published run in a single statement so readers never see a partial sync.
        state = _state(conn)
        if not state or not state["active_run"]:
            return None
        row = conn.execute("""SELECT p.details_json, s.* FROM gmc_product_snapshots p
            JOIN gmc_sync_state s ON p.run_id=s.active_run AND p.merchant_id=s.merchant_id
            WHERE s.merchant_id=? AND p.product_id=?""", (merchant_id(), str(product_id))).fetchone()
        if not row:
            return None
        details = {**json.loads(row["details_json"]), "sync": _metadata(dict(row))}
        details["summary"]["gmc_approval_status"] = _gmc_approval_status(details["summary"])
        return country_details(details, country)


def _heartbeat(conn, owner, scanned):
    changed = conn.execute("""UPDATE gmc_sync_state SET lease_until=?, scanned_offers=?
        WHERE merchant_id=? AND owner=?""", (time.time() + LEASE_SECONDS, scanned, merchant_id(), owner)).rowcount
    if changed != 1:
        raise RuntimeError("GMC sync lease was replaced by another worker")


def sync_snapshots(force=False, usa_only=False):
    """Stage a full account scan and atomically publish it; retain the old run on failure."""
    initialize()
    owner = uuid.uuid4().hex
    started = datetime.now(timezone.utc)
    with get_db(write=True) as conn:
        state = _state(conn)
        if state["owner"] and (state["lease_until"] or 0) > time.time():
            return {"status": "already_running"}
        if not force and state["next_sync_at"] and datetime.fromisoformat(state["next_sync_at"]) > started:
            return {"status": "not_due"}
        if state["owner"]:
            # An expired lease can leave staging rows after a process crash.
            conn.execute("DELETE FROM gmc_sync_offer_stage WHERE run_id=?", (state["owner"],))
            conn.execute("DELETE FROM gmc_product_snapshots WHERE run_id=? AND run_id != COALESCE(?, '')", (state["owner"], state["active_run"]))
        conn.execute("""UPDATE gmc_sync_state SET owner=?, lease_until=?, status='running',
            last_started_at=?, last_error=NULL, scanned_offers=0 WHERE merchant_id=?""",
            (owner, time.time() + LEASE_SECONDS, started.isoformat(), merchant_id()))
    scanned = 0
    try:
        by_product = _mapped_variants()
        token_path = Path(__file__).resolve().parents[1] / "errorsheet" / "token.json"
        logger.info("GMC database sync started for %s mapped products", len(by_product))
        if usa_only:
            _stage_previous_snapshot(owner)
        scanned, us_complete, checked_us_ids = _sync_us_offers(owner, by_product, token_path)
        capped = usa_only or scanned >= MAX_SCAN_OFFERS
        pages = [] if capped else iter_product_status_pages(merchant_id(), token_path, max_products=MAX_SCAN_OFFERS - scanned)
        for page in pages:
            page = page[:MAX_SCAN_OFFERS - scanned]
            scanned += len(page)
            values = []
            for status in page:
                product_id = _product_id_from_gmc_id(status["productId"])
                if product_id in by_product and status["productId"] not in checked_us_ids:
                    values.append((owner, product_id, status["productId"], json.dumps(status, separators=(",", ":"))))
            with get_db(write=True) as conn:
                _heartbeat(conn, owner, scanned)
                conn.executemany("INSERT OR REPLACE INTO gmc_sync_offer_stage VALUES (?, ?, ?, ?)", values)
            if scanned and scanned % 20000 == 0:
                logger.info("GMC database sync scanned %s offers", scanned)
            if scanned >= MAX_SCAN_OFFERS:
                capped = True
                break

        return _publish_staged(owner, started, scanned, by_product, capped, us_complete)
    except Exception:
        logger.exception("GMC database sync failed; keeping the last successful snapshot")
        with get_db(write=True) as conn:
            conn.execute("""UPDATE gmc_sync_state SET status='failed', owner=NULL, lease_until=NULL,
                last_error='The latest GMC sync failed. Previously saved data is still available.',
                next_sync_at=? WHERE merchant_id=? AND owner=?""",
                ((datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat(), merchant_id(), owner))
            conn.execute("DELETE FROM gmc_product_snapshots WHERE run_id=? AND run_id NOT IN (SELECT active_run FROM gmc_sync_state WHERE active_run IS NOT NULL)", (owner,))
            conn.execute("DELETE FROM gmc_sync_offer_stage WHERE run_id=?", (owner,))
        raise


def _mapped_variants():
    with get_db() as conn:
        variants = conn.execute("""SELECT DISTINCT CAST(product_id AS TEXT) product_id,
            CAST(variant_id AS TEXT) variant_id, sku, title FROM product_variants
            WHERE UPPER(TRIM(store_name))='TDO' AND TRIM(CAST(product_id AS TEXT)) != ''
            AND TRIM(CAST(variant_id AS TEXT)) != ''""").fetchall()
    by_product = defaultdict(list)
    for row in variants:
        by_product[row["product_id"]].append(dict(row))
    if not by_product:
        raise RuntimeError("No TDO variant mappings available; previous GMC snapshot retained")
    return by_product


def _stage_previous_snapshot(owner):
    """Keep other countries during a US-only repair, without calling Google for them."""
    with get_db() as conn:
        state = _state(conn)
        rows = conn.execute("SELECT product_id FROM gmc_product_snapshots WHERE run_id=?", (state["active_run"],)).fetchall()
    for row in rows:
        details = read_product_details(row["product_id"])
        if not details:
            continue
        values = [(owner, row["product_id"], s["productId"], json.dumps(s, separators=(",", ":"))) for s in statuses_from_details(details)]
        with get_db(write=True) as conn:
            _heartbeat(conn, owner, 0)
            conn.executemany("INSERT OR REPLACE INTO gmc_sync_offer_stage VALUES (?, ?, ?, ?)", values)


def _sync_us_offers(owner, by_product, token_path):
    """Check every mapped US offer before spending the remaining account-scan budget."""
    targets = list(dict.fromkeys(f"online:en:US:shopify_US_{pid}_{v['variant_id']}" for pid, variants in by_product.items() for v in variants))
    checked = set()
    for start in range(0, min(len(targets), MAX_SCAN_OFFERS), 800):
        batch = targets[start:min(start + 800, MAX_SCAN_OFFERS)]
        statuses = fetch_product_statuses(merchant_id(), token_path, batch)
        checked.update(batch)
        with get_db(write=True) as conn:
            _heartbeat(conn, owner, len(checked))
            # A genuine 404 removes an old US offer; request failures abort publication.
            conn.executemany("DELETE FROM gmc_sync_offer_stage WHERE run_id=? AND offer_id=?", [(owner, offer_id) for offer_id in batch])
            conn.executemany("INSERT OR REPLACE INTO gmc_sync_offer_stage VALUES (?, ?, ?, ?)", [(owner, _product_id_from_gmc_id(s["productId"]), s["productId"], json.dumps(s, separators=(",", ":"))) for s in statuses])
        logger.info("GMC US priority checked %s/%s offers", len(checked), len(targets))
    return len(checked), len(checked) == len(targets), checked


def _publish_staged(owner, started, scanned, by_product, capped, us_complete=False):
    # Preserve unvisited products from the prior snapshot during a capped scan.
    if capped:
        with get_db(write=True) as conn:
            _heartbeat(conn, owner, scanned)
            conn.execute("""INSERT OR IGNORE INTO gmc_product_snapshots
                SELECT ?, merchant_id, product_id, synced_at, summary_json, details_json
                FROM gmc_product_snapshots WHERE run_id=(SELECT active_run FROM gmc_sync_state WHERE merchant_id=?)""", (owner, merchant_id()))
    saved = 0
    for product_id, product_variants in by_product.items():
        with get_db() as conn:
            rows = conn.execute("SELECT status_json FROM gmc_sync_offer_stage WHERE run_id=? AND product_id=?", (owner, product_id)).fetchall()
        statuses = [json.loads(row["status_json"]) for row in rows]
        if capped and not statuses and not us_complete:
            continue
        summary = _gmc_bucket_from_statuses(statuses).get(product_id)
        if summary is None:
            summary = _new_gmc_bucket()
            summary.pop("codes")
            summary.pop("descriptions")
            summary.update(gmc_approval_status="unknown", gmc_top_codes=[], gmc_top_issues=[])
        summary["gmc_snapshot_partial"] = capped
        summary["gmc_approval_status"] = _gmc_approval_status(summary)
        expected = {f"online:en:{country}:shopify_{country}_{product_id}_{row['variant_id']}"
                    for row in product_variants for country in FEED_LABELS}
        expected.update(status["productId"] for status in statuses)
        details = build_product_details(product_id, statuses, product_variants, sorted(expected), summary)
        details["scan"] = {"complete": not capped, "limit": MAX_SCAN_OFFERS, "scanned_offers": scanned}
        details["coverage"]["us_feed_checked"] = us_complete
        if capped:
            missing = details["coverage"]["missing_offers"]
            details["coverage"]["missing_offers"] = [v for v in missing if us_complete and v.startswith("online:en:US:")]
            details["coverage"]["unchecked_offers"] = [v for v in missing if v not in details["coverage"]["missing_offers"]]
        summary["gmc_country_summaries"] = country_summaries(details, statuses)
        # Timestamp describes when the account scan started, not a subsequent DB read.
        details["fetched_at"] = started.isoformat()
        with get_db(write=True) as conn:
            _heartbeat(conn, owner, scanned)
            conn.execute("INSERT OR REPLACE INTO gmc_product_snapshots VALUES (?, ?, ?, ?, ?, ?)",
                (owner, merchant_id(), product_id, started.isoformat(), json.dumps(summary), json.dumps(details, separators=(",", ":"))))

        saved += 1

    completed = datetime.now(timezone.utc)
    with get_db(write=True) as conn:
        _heartbeat(conn, owner, scanned)
        # Manual product checks completed during this scan are newer than its results.
        conn.execute("""INSERT OR REPLACE INTO gmc_product_snapshots
            SELECT ?, merchant_id, product_id, synced_at, summary_json, details_json
            FROM gmc_product_snapshots
            WHERE run_id=(SELECT active_run FROM gmc_sync_state WHERE merchant_id=?)
                AND synced_at > ?""", (owner, merchant_id(), started.isoformat()))
        conn.execute("""UPDATE gmc_sync_state SET active_run=?, owner=NULL, lease_until=NULL,
            status=?, last_success_at=?, next_sync_at=?, saved_products=?, last_error=NULL
            WHERE merchant_id=?""", (owner, "capped" if capped else "completed", completed.isoformat(), (started + timedelta(seconds=INTERVAL_SECONDS)).isoformat(), saved, merchant_id()))
    logger.info("GMC database sync published %s products from %s offers", saved, scanned)
    # Delete only unpublished generations. A failed scan cannot clear saved data.
    with get_db(write=True) as conn:
        conn.execute("DELETE FROM gmc_product_snapshots WHERE merchant_id=? AND run_id != (SELECT active_run FROM gmc_sync_state WHERE merchant_id=?)", (merchant_id(), merchant_id()))
        conn.execute("DELETE FROM gmc_sync_offer_stage WHERE run_id=?", (owner,))
    return {"status": "capped" if capped else "completed", "products": saved, "scanned_offers": scanned}


def publish_capped_staging():
    """Finalize a stopped legacy worker without fetching another Google page."""
    with get_db() as conn:
        state = _state(conn)
    if not state or state["status"] != "capped_pending" or state["scanned_offers"] < MAX_SCAN_OFFERS:
        raise RuntimeError("No stopped capped scan is ready for publication")
    return _publish_staged(state["owner"], datetime.fromisoformat(state["last_started_at"]),
                           state["scanned_offers"], _mapped_variants(), True)


def register_scheduler(scheduler):
    initialize()
    # A light DB-only due check also resumes overdue work after a restart and retries failures.
    # Google is contacted only when the persisted 12-hour deadline is reached.
    scheduler.add_job(sync_snapshots, "interval", minutes=1, id="gmc_database_sync",
                      replace_existing=True, max_instances=1, coalesce=True,
                      next_run_time=datetime.now(timezone.utc) + timedelta(seconds=15))
