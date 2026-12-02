"""Catalog gaps found against verified competitor sources.

Every read here hits the local mirror only. Walking nine vendor tabs takes tens
of seconds, so the sheet is touched by /sync and by the scheduler, never by a
page load.
"""
import asyncio
import json
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from auth import require_section
from services.dashboard_features import enforce_dashboard_feature
from database import get_db
from services import verified_sources_sync

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/missing-items", tags=["missing-items"])

def _require_missing_items(*keys: str, need_edit: bool = False):
    base = require_section(["products", "product_errors"], need_edit=need_edit)

    def checker(user: dict = Depends(base)):
        # This UI is only mounted in Product Errors. Products edit remains an
        # original mutation prerequisite alternative, not a feature bypass.
        for key in keys:
            try:
                enforce_dashboard_feature(user, "product_errors", key)
                return user
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
        raise HTTPException(status_code=403, detail="Product Errors Missing access required")
    return checker


view_access = _require_missing_items("can_feature_pe_missing")

VALID_STATUSES = {"not_carried", "missing_colors", "out_of_stock"}

# The problems the walkthrough asked to see. OUT_OF_STOCK is a CARRY status, so
# it is reachable by its own filter but never part of "All Problems".
DEFAULT_STATUSES = ("not_carried", "missing_colors")

# Sorting is server-side because the table is paginated: sorting the 50 rows
# already fetched would reorder the page, not the result.
SORTABLE = {
    "style": "style_number",
    "vendor": "vendor",
    "competitor": "competitor_name",
    "status": "status",
    "competitor_price": "competitor_price",
    "tdo_price": "tdo_price",
    "first_seen": "first_seen_at",
}

# One sync at a time. The sheet read takes ~35s and the prune is destructive;
# a manual click landing on top of the monthly job would interleave two
# reconciliations over the same rows.
_sync_lock = asyncio.Lock()


def _row_to_item(row) -> dict:
    def arr(raw):
        try:
            parsed = json.loads(raw) if raw else []
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []

    return {
        "id": row["id"],
        "vendor": row["vendor"],
        "style_number": row["style_number"],
        "title": row["title"],
        "image_url": row["image_url"],
        "competitor_name": row["competitor_name"],
        "source_url": row["source_url"],
        "competitor_url": row["competitor_url"],
        "status": row["status"],
        "raw_status": row["raw_status"],
        "missing_colors": arr(row["missing_colors"]),
        "all_colors": arr(row["all_colors"]),
        "vendor_price": row["vendor_price"],
        "competitor_price": row["competitor_price"],
        "tdo_price": row["tdo_price"],
        "sheet_name": row["sheet_name"],
        "sheet_row_id": row["sheet_row_id"],
        "last_synced_at": row["last_synced_at"],
        "first_seen_at": row["first_seen_at"],
        "issue_fingerprint": row["issue_fingerprint"],
        # The merchandiser's own columns from the sheet — what was decided,
        # when, and whether it was marked done.
        "sheet_note": row["sheet_note"],
        "sheet_action_at": row["sheet_action_at"],
        "sheet_done": row["sheet_done"],
        "is_resolved": bool(row["is_resolved"]),
        "notes": row["notes"],
    }


@router.get("")
def list_missing_items(
    search: Optional[str] = None,
    vendor: Optional[str] = None,
    competitor: Optional[str] = None,
    status: Optional[str] = None,
    include_resolved: bool = False,
    new_since: Optional[str] = None,
    sort_by: Optional[str] = None,
    sort_dir: str = Query("asc", pattern="^(asc|desc)$"),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    user: dict = Depends(view_access),
):
    where = []
    params: list = []

    if not include_resolved:
        where.append("is_resolved = 0")
    if vendor and vendor.lower() != "all":
        where.append("vendor = ?")
        params.append(vendor)
    if competitor and competitor.lower() != "all":
        # Filtered here rather than in the page, so the count and the rows agree.
        where.append("competitor_name = ?")
        params.append(competitor)
    if status and status.lower() != "all":
        if status not in VALID_STATUSES:
            raise HTTPException(status_code=400, detail="Unknown status filter")
        where.append("status = ?")
        params.append(status)
    else:
        # Unfiltered means the two problems that were actually asked for.
        where.append(f"status IN ({','.join('?' * len(DEFAULT_STATUSES))})")
        params.extend(DEFAULT_STATUSES)
    if new_since:
        # "What's new" — gaps that appeared after the given ISO timestamp.
        where.append("first_seen_at >= ?")
        params.append(new_since)
    if search:
        # Style, title, vendor and colour all read as "the thing I am looking
        # for" to someone typing into one box, so one box searches all of them.
        like = f"%{search.strip()}%"
        where.append(
            "(style_number LIKE ? OR title LIKE ? OR vendor LIKE ? OR missing_colors LIKE ?)"
        )
        params.extend([like, like, like, like])

    clause = f"WHERE {' AND '.join(where)}" if where else ""

    with get_db() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) AS c FROM verified_sources_missing_items {clause}", params
        ).fetchone()["c"]

        if sort_by:
            if sort_by not in SORTABLE:
                raise HTTPException(status_code=400, detail="Unknown sort column")
            # Column name comes from the whitelist above, never from the caller.
            order = f"{SORTABLE[sort_by]} {'DESC' if sort_dir == 'desc' else 'ASC'}"
        else:
            # Default: worst problem first, then a stable alphabetical order.
            order = ("CASE status WHEN 'not_carried' THEN 0 "
                     "WHEN 'out_of_stock' THEN 1 ELSE 2 END, vendor, style_number")

        rows = conn.execute(
            f"""SELECT * FROM verified_sources_missing_items {clause}
                ORDER BY {order}
                LIMIT ? OFFSET ?""",
            [*params, page_size, (page - 1) * page_size],
        ).fetchall()

    return {
        "items": [_row_to_item(r) for r in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.get("/stats")
def missing_item_stats(user: dict = Depends(_require_missing_items("can_feature_pe_missing", "can_feature_pe_connection_sheet"))):
    with get_db() as conn:
        by_status = {
            r["status"]: r["c"]
            for r in conn.execute(
                "SELECT status, COUNT(*) AS c FROM verified_sources_missing_items "
                "WHERE is_resolved = 0 GROUP BY status"
            ).fetchall()
        }
        vendors = conn.execute(
            "SELECT COUNT(DISTINCT vendor) AS c FROM verified_sources_missing_items"
        ).fetchone()["c"]
        resolved = conn.execute(
            "SELECT COUNT(*) AS c FROM verified_sources_missing_items WHERE is_resolved = 1"
        ).fetchone()["c"]
        last = conn.execute(
            "SELECT MAX(last_synced_at) AS t FROM verified_sources_missing_items"
        ).fetchone()["t"]

        # The card counts colour options we are short of, not the rows carrying
        # them — one style missing three colours is three gaps to merchandise.
        color_rows = conn.execute(
            "SELECT missing_colors FROM verified_sources_missing_items "
            "WHERE status = 'missing_colors' AND is_resolved = 0"
        ).fetchall()

    missing_variants = 0
    for r in color_rows:
        try:
            parsed = json.loads(r["missing_colors"] or "[]")
            missing_variants += len(parsed) if isinstance(parsed, list) else 0
        except Exception:
            pass

    return {
        # What "All Problems" shows, so the cards and the table agree.
        "actionable_total": sum(by_status.get(k, 0) for k in DEFAULT_STATUSES),
        "total_missing_styles": by_status.get("not_carried", 0),
        "missing_color_variants": missing_variants,
        "out_of_stock": by_status.get("out_of_stock", 0),
        "styles_with_missing_colors": by_status.get("missing_colors", 0),
        "active_vendors": vendors,
        "resolved": resolved,
        "last_synced_at": last,
    }


@router.get("/vendors")
def missing_item_vendors(user: dict = Depends(view_access)):
    with get_db() as conn:
        rows = conn.execute(
            """SELECT vendor,
                      COUNT(*) AS total,
                      SUM(status = 'not_carried')   AS not_carried,
                      SUM(status = 'missing_colors') AS missing_colors,
                      SUM(status = 'out_of_stock')   AS out_of_stock
               FROM verified_sources_missing_items
               WHERE is_resolved = 0 AND status IN (?, ?)
               GROUP BY vendor ORDER BY total DESC""",
            DEFAULT_STATUSES,
        ).fetchall()
        competitors = [
            r["competitor_name"]
            for r in conn.execute(
                "SELECT DISTINCT competitor_name FROM verified_sources_missing_items "
                "WHERE competitor_name IS NOT NULL AND is_resolved = 0 "
                f"AND status IN ({','.join('?' * len(DEFAULT_STATUSES))}) "
                "ORDER BY competitor_name",
                DEFAULT_STATUSES,
            ).fetchall()
        ]

    return {
        "competitors": competitors,
        "vendors": [
            {
                "vendor": r["vendor"],
                "total": r["total"],
                "not_carried": r["not_carried"] or 0,
                "missing_colors": r["missing_colors"] or 0,
                "out_of_stock": r["out_of_stock"] or 0,
            }
            for r in rows
        ]
    }


def _last_run(conn) -> Optional[dict]:
    row = conn.execute(
        "SELECT * FROM verified_sources_sync_state ORDER BY id DESC LIMIT 1"
    ).fetchone()
    if not row:
        return None
    return {
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "outcome": row["outcome"],
        "tabs_completed": json.loads(row["tabs_completed"] or "[]"),
        "tabs_skipped": json.loads(row["tabs_skipped"] or "[]"),
        "rows_upserted": row["rows_upserted"],
        "rows_removed": row["rows_removed"],
    }


@router.get("/sources")
async def verified_sources(user: dict = Depends(_require_missing_items("can_feature_pe_missing_sources"))):
    """The vendor -> two-sources registry, and whether each vendor is covered.

    "Tracked" means the last sync successfully read a tab for that vendor, not
    that the vendor currently has a problem. Those are different questions: a
    vendor we check every month and find nothing wrong with is the best case,
    and reading it off the problem table would have labelled it unchecked.

    Served from the mirrored registry so an ordinary page load makes no Sheets
    call; the first request after a deploy populates it.
    """
    def _load():
        with get_db() as conn:
            rows = conn.execute(
                "SELECT vendor, tdo_listings, competitor_inventory, source_1, source_2 "
                "FROM verified_sources_registry ORDER BY tdo_listings DESC"
            ).fetchall()
            if not rows:
                verified_sources_sync.refresh_registry(conn)
                rows = conn.execute(
                    "SELECT vendor, tdo_listings, competitor_inventory, source_1, source_2 "
                    "FROM verified_sources_registry ORDER BY tdo_listings DESC"
                ).fetchall()

            run = _last_run(conn)
            # Coverage comes from the tabs the last run actually completed.
            covered = {t.strip().lower() for t in (run or {}).get("tabs_completed", [])}
            # Sheet1 is the LaDivine tab; its title is not the vendor name.
            vendors_in_tabs = {
                r["vendor"].strip().lower()
                for r in conn.execute(
                    "SELECT DISTINCT vendor, sheet_name FROM verified_sources_missing_items"
                ).fetchall()
                if (r["sheet_name"] or "").strip().lower() in covered
            }
            covered |= vendors_in_tabs
            return rows, run, covered

    rows, run, covered = await asyncio.to_thread(_load)

    sources = [
        {
            "vendor": r["vendor"],
            "tdo_listings": r["tdo_listings"],
            "competitor_inventory": r["competitor_inventory"],
            "source_1": r["source_1"],
            "source_2": r["source_2"],
            "is_tracked": r["vendor"].strip().lower() in covered,
        }
        for r in rows
    ]
    return {
        "sources": sources,
        "total": len(sources),
        "tracked": sum(1 for r in sources if r["is_tracked"]),
        "last_run": run,
    }


@router.post("/sync")
async def sync_missing_items(user: dict = Depends(_require_missing_items("can_feature_pe_missing_sync", need_edit=True))):
    """Re-read the tracker and reconcile.

    The sheet walk is ~35s of blocking I/O. Run inline on an async route it
    holds the event loop for that whole time and every other request on the
    server waits behind it, so it goes to a worker thread — the same way
    routes/admin.py and routes/analytics.py handle their slow calls.
    """
    if _sync_lock.locked():
        raise HTTPException(
            status_code=409,
            detail="A sync is already running. Wait for it to finish.",
        )

    async with _sync_lock:
        def _run():
            with get_db() as conn:
                result = verified_sources_sync.sync(conn)
                verified_sources_sync.refresh_registry(conn)
                return result
        try:
            return await asyncio.to_thread(_run)
        except Exception as exc:
            # The upstream message can carry sheet ids and service-account
            # detail, so it is logged and not returned.
            logger.exception("Verified-sources sync failed")
            raise HTTPException(
                status_code=502,
                detail="Could not read the competitor tracker. The sheet may be "
                       "unreachable or access may have changed.",
            ) from exc


class ResolveRequest(BaseModel):
    """Both fields optional, so each call says only what it means to change.

    With `notes` defaulting to None and being written unconditionally, a plain
    "hide this row" request wiped whatever the last person had typed against it.
    """
    is_resolved: Optional[bool] = None
    notes: Optional[str] = None


@router.patch("/{item_id}/resolve")
def resolve_missing_item(
    item_id: int, req: ResolveRequest, user: dict = Depends(_require_missing_items("can_feature_pe_missing_resolve", need_edit=True))
):
    """Hide or restore a row, and/or set its note.

    This changes nothing outside this table: it does not create a listing, add
    a colour variation, or write to the tracker. It records that a human has
    dealt with the row so it stops occupying the queue.
    """
    sent = req.model_dump(exclude_unset=True)
    if not sent:
        raise HTTPException(status_code=400, detail="Nothing to update")

    sets, params = [], []
    if "is_resolved" in sent:
        sets.append("is_resolved = ?")
        params.append(1 if sent["is_resolved"] else 0)
    if "notes" in sent:
        sets.append("notes = ?")
        params.append(sent["notes"])

    with get_db(write=True) as conn:
        row = conn.execute(
            "SELECT id FROM verified_sources_missing_items WHERE id = ?", (item_id,)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Item not found")
        conn.execute(
            f"UPDATE verified_sources_missing_items SET {', '.join(sets)} WHERE id = ?",
            [*params, item_id],
        )
        conn.commit()
        updated = conn.execute(
            "SELECT * FROM verified_sources_missing_items WHERE id = ?", (item_id,)
        ).fetchone()

    logger.info("missing-items row %s updated by user %s: %s",
                item_id, user.get("id"), sorted(sent))
    return _row_to_item(updated)


@router.get("/sync-state")
def sync_state(user: dict = Depends(view_access)):
    """What the last reconciliation managed to do — drives the stale banner."""
    with get_db() as conn:
        return {"last_run": _last_run(conn)}
