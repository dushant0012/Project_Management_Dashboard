"""Stock on hand per style, and whether that style opens in the Products
dashboard — both answered from memory.

WHY AN INDEX AND NOT A QUERY
----------------------------
The Styles Bought sheet asks the same two questions once per row, and a customer
can have forty rows. As SQL that is eighty lookups across two SQLite files on
every popup open, and neither file carries an index on the column we would
filter by. The query planner is not the problem; the per-row round trip is.

So the whole answer is precomputed ONCE into a dict and kept in the process:
about 37,000 styles, a few megabytes, and a lookup that is a hash probe. A sheet
of any size then costs one dict access per row and no I/O whatsoever. The build
runs on a timer, never on the read path, so no request ever pays for it.

THE THREE SOURCES, AND WHY THERE ARE THREE
------------------------------------------
  1. `product_variants` (app.db) — per-variant quantities from the Shopify
     inventory sync. The only source whose timestamp means "we checked the
     inventory then". Covers ~675 styles.
  2. `products` (data.db) — one row per product per store. `sync_store_products`
     writes `total_inventory` and `updated_at` in the same statement from the
     same Shopify response, so its timestamp IS a count — but the job runs
     rarely (the live table was six weeks old when this was written), so those
     numbers are usually reported as `stale`.
  3. `dashboard` (data.db) — the table the Products dashboard itself lists from.
     Membership here is the ONLY honest answer to "does this style open in
     Products?", because `?style=` resolves against exactly this set. Its
     `total_inventory` is a precomputed roll-up and its `created_at` is when the
     ROW was written — neither is an inventory check.

WHAT WAS WRONG BEFORE, AND WHAT THE RULES ARE NOW
-------------------------------------------------
Three defects were confirmed against the live database on 14 Sep 2026, and the
rules below exist because of them. They are not style preferences.

1. FALSE FRESHNESS. Every variant-sourced style was stamped with the table-wide
   `MAX(updated_at)` — today's timestamp, because SOME style was synced today.
   Style CDCM369 (354 units) was last counted on 25 June and the API reported it
   `as_of` 14 September; 339 of 675 variant styles were mis-stamped this way.
   → `as_of` is now grouped PER STYLE (and per store), so it is the timestamp of
     the rows the number was actually computed from. A source that cannot say
     when it was counted reports `as_of_kind = "record_written"` and never
     borrows another style's freshness.

2. CROSS-STORE SUM. Quantities were grouped by style alone, so the four stores
   were added together: style 1284 is TDO 33, WDO 33, KOS 33, IM 33 and the API
   returned 132. The four numbers are IDENTICAL because the stores mirror one
   catalogue — the same 33 units counted four times.
   → Nothing is ever summed across stores. Quantities are held per store, and
     exactly ONE store answers: the one asked for, or otherwise the first of
     `STORE_PREFERENCE` that has a number. `scope` names it and `by_store`
     carries them all, so the figure is never passed off as a company total.

     Requiring the stores to AGREE was tried and was wrong: they drift by a unit
     or two between syncs (1386 is 321/321/321/313), and demanding equality
     turned that drift into "unknown" — a style with 321 in stock drew "?".
     A figure is now returned whenever any store has one.

3. UNKNOWN AS ZERO. A style with no record returned nothing and the sheet drew
   `0`, which reads as sold out.
   → `qty` is `None` for anything not actually known, and `status` says which
     kind of not-known it is. Callers must render `None` as unknown, never as a
     number.

Stock and linkability are deliberately INDEPENDENT. A style can have a number
and no link (known to the catalogue, absent from the dashboard) or a link and no
number. Collapsing them would mean hiding one to explain the other.
"""

from __future__ import annotations

import logging
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from typing import Any, Iterable

from config import settings
from services.dashboard_visibility import visible_sql_for

log = logging.getLogger(__name__)

# Built into a new dict and swapped in one assignment, so readers keep serving
# the previous index for the whole rebuild and never see a half-filled one.
_index: dict[str, dict[str, Any]] = {}
_meta: dict[str, Any] = {"built_at": None, "styles": 0, "linkable": 0, "sources": {}, "building": False}
_lock = threading.Lock()

# How stale an index may be before a read rebuilds it. The background job
# normally gets there first; this is the backstop for a process left idle.
MAX_AGE_SECONDS = 30 * 60

# Beyond this, a count is reported as `stale` rather than `ok`. The inventory
# sync runs on a multi-hour cadence and only covers part of the catalogue, so a
# number a few days old is ordinary — a number weeks old is a different claim
# and the reader is told so rather than being left to assume.
STALE_AFTER_DAYS = 7

# A style code is the leading token of a SKU, before the first dash:
# "LN5243-Sienna-3XL" -> "LN5243".
#
# The two alternatives are not decoration. A bare number needs THREE digits,
# because two digits followed by a letter is a size, not a style: "14W", "20W"
# and "2XL" all parse as styles under a looser pattern, and then the index fills
# up with sizes that every sheet then matches against. With leading letters the
# ambiguity does not arise, so two digits are allowed there.
_STYLE_FROM_SKU = re.compile(r"^(?:[A-Za-z]{1,5}\d{2,6}[A-Za-z]?|\d{3,6}[A-Za-z]?)(?=-|$)")

# The key a store-less source is filed under. Not a store name, and deliberately
# not spellable as one, so it can never be mistaken for "the TDO number".
ALL_STORES = "*"

# ── WHICH STORE ANSWERS, WHEN NOBODY ASKED FOR ONE ────────────────────────────
#
# The stores mirror ONE warehouse: style 1284 is 33 in all four, 1400 is 34 in
# all four. So the stock of a style is one store's number, not the four added
# together — that was the original bug, and it is still never done.
#
# But they are not always byte-identical. Each store syncs at its own moment, so
# a sale between two syncs leaves a drift: 1386 reads 321 / 321 / 321 / 313, and
# 1580 reads 269 / 268 / 268 / 268. An earlier version of this required exact
# agreement and reported anything else as "no single figure" — which turned a
# one-unit drift into an unknown, and the sheet drew "?" for a style with 268 in
# stock. That is a worse answer than any of the four numbers.
#
# So one store ANSWERS, chosen by a fixed preference rather than by comparing
# values. TDO is the primary storefront and is first; the rest follow in the
# order they are operated. The choice is deterministic, so the same style always
# reports the same figure, and `scope` names the store the number came from, so
# it is never passed off as a company-wide total. Every store's number stays in
# `by_store`, so the drift is visible instead of being hidden or averaged.
STORE_PREFERENCE = ("TDO", "WDO", "KOS", "IM", "FAIRE")


def style_key(value: str | None) -> str:
    """The lookup key: one style code, upper-cased and trimmed."""
    return str(value or "").strip().upper()


def store_key(value: str | None) -> str:
    """Store codes are written TDO/tdo/`Tdo ` in different tables."""
    return str(value or "").strip().upper()


def style_from_sku(sku: str | None) -> str | None:
    match = _STYLE_FROM_SKU.match(str(sku or "").strip())
    return match.group(0).upper() if match else None


def _connect(path: str) -> sqlite3.Connection | None:
    """Read-only: a rebuild must never take a write lock on a file the rest of
    the app is using, nor wait behind one."""
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        return conn
    except sqlite3.Error:
        return None


class SourceError(Exception):
    """A source could not be read at all.

    Distinct from a source that legitimately returned nothing, and the
    difference decides whether the index may be replaced. Swallowing this was a
    real bug: one transient "disk I/O error" on the catalogue file quietly cut
    the index from 39,919 styles to 673, and every sheet then rendered its
    styles as unknown and unclickable with nothing on screen to say why.
    """


def _query(path: str, sql: str) -> list[sqlite3.Row]:
    conn = _connect(path)
    if not conn:
        raise SourceError(f"could not open {path}")
    try:
        return conn.execute(sql).fetchall()
    except sqlite3.Error as exc:
        raise SourceError(f"{path}: {exc}") from exc
    finally:
        conn.close()


def _safe(name: str, loader):
    """Run one source, and turn a failure into a reported absence rather than a
    silent one. Returns `(value, error)`."""
    try:
        return loader(), None
    except SourceError as exc:
        log.warning("[StyleStock] source %s unavailable: %s", name, exc)
        return None, str(exc)


def _parse_ts(value: str | None) -> datetime | None:
    """The three tables write three formats: an ISO string with a `Z`, an ISO
    string with a `T` and no zone, and `YYYY-MM-DD HH:MM:SS`. A timestamp that
    cannot be read is treated as ABSENT rather than as now — the whole point of
    this module's rewrite is that unknown freshness is never dressed up as
    fresh."""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def age_days(value: str | None) -> float | None:
    parsed = _parse_ts(value)
    if not parsed:
        return None
    return (datetime.now(timezone.utc) - parsed).total_seconds() / 86_400.0


# ── The sources ───────────────────────────────────────────────────────────────
#
# Each returns `{style: {store: (qty, as_of)}}`. The per-store split is the
# whole fix for the cross-store sum: nothing downstream is able to add two
# stores together, because it never sees them added.


def _from_variants() -> dict[str, dict[str, tuple[int, str | None]]]:
    """Per-variant quantities, summed within ONE store, with that store's own
    latest sync time. Summing within a store is correct — those are the sizes
    and colours of one product.

    NULL means UNTRACKED, not zero: Shopify does not count stock for a variant
    whose `inventory_management` is empty, and the sync now stores that as NULL
    rather than 0 (see `_variant_is_tracked` in routes/products.py). So:

      * untracked variants are excluded from the sum — `SUM` skips NULL, and
        `COALESCE(...,0)` would have folded them back in as zero;
      * a store whose variants are ALL untracked has no number at all, and is
        left out of the result so the style falls through to another store or
        another source, instead of reporting a fabricated 0.
    """
    rows = _query(
        settings.DB_PATH,
        """SELECT upper(trim(style_number))  AS style,
                  upper(trim(store_name))    AS store,
                  SUM(inventory_quantity)    AS qty,
                  COUNT(inventory_quantity)  AS tracked,
                  MAX(updated_at)            AS as_of
           FROM product_variants
           WHERE trim(COALESCE(style_number, '')) <> ''
             AND trim(COALESCE(store_name, '')) <> ''
           GROUP BY 1, 2""",
    )
    out: dict[str, dict[str, tuple[int, str | None]]] = {}
    for row in rows:
        if not row["tracked"]:
            continue
        out.setdefault(row["style"], {})[row["store"]] = (int(row["qty"] or 0), row["as_of"])
    return out


def _from_products() -> dict[str, dict[str, tuple[int, str | None]]]:
    """The broad fallback, also per store. Styles are not stored here, so they
    are cut from the SKU in SQL and validated in Python — the cut is cheap, the
    regex is not, and grouping first means it runs once per style instead of
    once per product."""
    rows = _query(
        settings.DATA_DB_PATH,
        """SELECT CASE WHEN instr(sku, '-') > 0
                       THEN substr(sku, 1, instr(sku, '-') - 1)
                       ELSE sku END        AS prefix,
                  upper(trim(store_name))  AS store,
                  SUM(COALESCE(total_inventory, 0)) AS qty,
                  MAX(updated_at)          AS as_of
           FROM products
           WHERE trim(COALESCE(sku, '')) <> ''
             AND trim(COALESCE(store_name, '')) <> ''
           GROUP BY 1, 2""",
    )
    out: dict[str, dict[str, tuple[int, str | None]]] = {}
    for row in rows:
        style = style_from_sku(row["prefix"])
        if not style:
            continue
        per_store = out.setdefault(style, {})
        qty, as_of = per_store.get(row["store"], (0, None))
        # Several products can share one style within a store (one per colour),
        # so they add up — within the store, never across it.
        newest = max([t for t in (as_of, row["as_of"]) if t], default=None)
        per_store[row["store"]] = (qty + int(row["qty"] or 0), newest)
    return out


def _from_dashboard() -> tuple[dict[str, tuple[str, int, str | None]], int]:
    """The styles the Products dashboard actually LISTS.

    Filtered by the page's own visibility rule, not merely by membership of the
    `dashboard` table — and that distinction is the whole point of this
    function. The page hides scratch rows and Faire-only rows, so a style that
    is in the table but excluded by those rules would be made clickable here and
    then land the reader on "No products found". Importing the predicate rather
    than restating it means the two can never disagree.

    The ORIGINAL spelling is kept beside the upper-cased key, because that is
    what `/products?style=` has to be given — matching is case-insensitive, the
    link is not.

    `created_at` is carried, but as the ROW's write time. It is not an inventory
    check and is never presented as one.
    """
    conn = _connect(settings.DATA_DB_PATH)
    if not conn:
        raise SourceError(f"could not open {settings.DATA_DB_PATH}")
    try:
        rows = conn.execute(
            f"""SELECT upper(trim(style)) AS key,
                       min(trim(style))   AS style,
                       SUM(COALESCE(total_inventory, 0)) AS qty,
                       MAX(created_at)    AS as_of
                FROM dashboard
                WHERE trim(COALESCE(style, '')) <> ''
                  AND {visible_sql_for(conn)}
                GROUP BY upper(trim(style))"""
        ).fetchall()
    except sqlite3.Error as exc:
        raise SourceError(f"{settings.DATA_DB_PATH}: {exc}") from exc
    finally:
        conn.close()
    return {r["key"]: (r["style"], int(r["qty"] or 0), r["as_of"]) for r in rows}, len(rows)


def refresh() -> dict[str, Any]:
    """Rebuild the index and swap it in. Safe to call from anywhere; concurrent
    callers get the current metadata rather than a second build."""
    global _index
    with _lock:
        if _meta["building"]:
            return dict(_meta)
        _meta["building"] = True

    try:
        loaded, errors = {}, {}
        for name, loader in (
            ("dashboard", _from_dashboard),
            ("catalogue", _from_products),
            ("variants", _from_variants),
        ):
            value, error = _safe(name, loader)
            if error:
                errors[name] = error
            loaded[name] = value

        # A partial build must never REPLACE a good index. Losing one file for a
        # minute would otherwise wipe most styles out of the sheet, and the next
        # successful rebuild would put them back — a flicker between "no stock
        # anywhere" and normal that nobody could explain. The old index keeps
        # serving; `status()` reports the degradation.
        if errors and _index:
            with _lock:
                _meta["degraded"] = errors
            log.warning("[StyleStock] keeping the previous index; sources failed: %s", ", ".join(errors))
            return dict(_meta)

        dashboard, dashboard_rows = loaded["dashboard"] or ({}, 0)
        catalogue = loaded["catalogue"] or {}
        variants = loaded["variants"] or {}

        built: dict[str, dict[str, Any]] = {}

        def entry_for(key: str) -> dict[str, Any]:
            return built.setdefault(key, {"link_style": None, "variants": None, "catalogue": None, "dashboard": None})

        # Every source is kept SEPARATELY rather than one overwriting another's
        # quantity. Which one answers is decided at read time, because that is
        # where the store being asked about is known — and a store the variant
        # sync has never covered must be able to fall through to the catalogue
        # for that store rather than being answered with another store's count.
        for key, per_store in catalogue.items():
            entry_for(key)["catalogue"] = per_store
        for key, per_store in variants.items():
            entry_for(key)["variants"] = per_store
        for key, (style, qty, as_of) in dashboard.items():
            entry = entry_for(key)
            entry["dashboard"] = {ALL_STORES: (qty, as_of)}
            # Set regardless of which source supplies the quantity: being listed
            # in the dashboard is what makes a style openable, and that is true
            # even when a better count comes from somewhere else.
            entry["link_style"] = style

        _index = built
        with _lock:
            _meta.update({
                "built_at": time.time(),
                "degraded": errors or None,
                "styles": len(built),
                "linkable": sum(1 for e in built.values() if e.get("link_style")),
                "sources": {
                    "variants":  {"styles": len(variants)},
                    "dashboard": {"styles": dashboard_rows},
                    "catalogue": {"styles": len(catalogue)},
                },
            })
    finally:
        with _lock:
            _meta["building"] = False
    return dict(_meta)


def _fresh_enough() -> bool:
    built_at = _meta.get("built_at")
    return bool(built_at) and (time.time() - built_at) < MAX_AGE_SECONDS


def ensure_ready() -> None:
    """Build on first use. A cold process pays for one build on its first popup;
    every request after it pays nothing."""
    if not _fresh_enough():
        refresh()


UNKNOWN: dict[str, Any] = {
    "qty": None,
    "source": None,
    "as_of": None,
    "as_of_kind": None,
    "status": "unknown",
    "scope": None,
    "by_store": {},
    "link_style": None,
}


def _resolve_source(
    per_store: dict[str, tuple[int, str | None]] | None,
    store: str | None,
) -> tuple[int | None, str | None, str, dict[str, int]] | None:
    """One source's answer for one style: `(qty, as_of, scope, by_store)`.

    Returns None — and ONLY None — when this source knows nothing about the
    style, or nothing about the store that was asked for, so the caller can try
    the next source. Whenever it does know, a number comes back: there is no
    case in which a source holds quantities and still answers "unknown".
    """
    if not per_store:
        return None
    by_store = {name: qty for name, (qty, _) in per_store.items()}

    if store:
        wanted = store_key(store)
        if wanted in per_store:
            qty, as_of = per_store[wanted]
            return qty, as_of, wanted, by_store
        # A store-less source (the dashboard roll-up) can still answer a
        # store-scoped question, but only by saying which scope it is.
        if ALL_STORES in per_store:
            qty, as_of = per_store[ALL_STORES]
            return qty, as_of, ALL_STORES, by_store
        return None

    # No store asked for: one store answers, by preference. Never a sum, never a
    # comparison of values — see STORE_PREFERENCE for why comparing them was
    # itself the bug.
    order = [name for name in STORE_PREFERENCE if name in per_store]
    order += sorted(name for name in per_store if name not in STORE_PREFERENCE)
    chosen = order[0]
    qty, as_of = per_store[chosen]
    # `scope` says which store this is, except for a store-less roll-up, which
    # keeps its own marker rather than being labelled as a store.
    scope = ALL_STORES if chosen == ALL_STORES else (
        chosen if len(per_store) == 1 else f"{chosen} (of {len(per_store)} stores)"
    )
    return qty, as_of, scope, by_store


def _entry_for(raw: dict[str, Any], store: str | None) -> dict[str, Any]:
    """Best available answer for one style, with its provenance attached."""
    result = dict(UNKNOWN)
    result["link_style"] = raw.get("link_style")

    # `catalogue` counts as an inventory read: `sync_store_products` writes
    # `total_inventory` and `updated_at` in the same statement, from the same
    # Shopify response, so that timestamp IS when the stock was counted — just
    # by a job that runs far less often, which the age then reports as stale.
    #
    # `dashboard` does not: `total_inventory` there is a precomputed roll-up and
    # `created_at` is when the ROW was written (CDCM369's says August 2025), so
    # it can only ever be offered as unverified.
    for source, kind in (("variants", "inventory_sync"), ("catalogue", "inventory_sync"), ("dashboard", "record_written")):
        resolved = _resolve_source(raw.get(source), store)
        if resolved is None:
            continue
        qty, as_of, scope, by_store = resolved
        age = age_days(as_of)
        if kind == "record_written" or age is None:
            # A timestamp that says when a row was rewritten is not a claim that
            # the stock was counted then, so the number is offered as
            # unverified rather than as fresh or stale.
            status = "unverified"
        else:
            status = "stale" if age > STALE_AFTER_DAYS else "ok"
        result.update({
            "qty": qty,
            "source": source,
            "as_of": as_of,
            "as_of_kind": kind,
            "status": status,
            "scope": scope,
            "by_store": by_store,
        })
        return result

    return result


def for_styles(styles: Iterable[str | None], store: str | None = None) -> dict[str, dict[str, Any]]:
    """What a sheet needs for the styles it is about to draw.

    `store` scopes the answer to one store's inventory. Without it the first
    store in `STORE_PREFERENCE` that has a number answers — never a sum, and
    never a refusal because two stores drifted apart by a unit.

    Styles the index has never heard of are returned too, as an explicit
    `status="unknown"` with `qty=None`. An absent style is genuinely UNKNOWN,
    not zero, and the caller has to be able to tell the difference: "none left"
    and "we have no record" lead to different decisions.
    """
    ensure_ready()
    index = _index
    out: dict[str, dict[str, Any]] = {}
    for raw_style in styles:
        key = style_key(raw_style)
        if not key or key in out:
            continue
        out[key] = _entry_for(index.get(key) or {}, store)
    return out


def status() -> dict[str, Any]:
    with _lock:
        meta = dict(_meta)
    built_at = meta.get("built_at")
    meta["age_seconds"] = round(time.time() - built_at, 1) if built_at else None
    meta["stale_after_days"] = STALE_AFTER_DAYS
    return meta
