"""Bounded, read-only product queries for MCP clients needing more than 30 styles."""
from __future__ import annotations

import re
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

from config import settings
from services.dashboard_visibility import dashboard_columns, visible_sql

DEFAULT_PRODUCTS = 250
MAX_PRODUCTS = 5000
SORT_FIELDS = ("sold", "retail_sold", "returns", "return_rate", "views", "inventory",
               "retail_price", "wholesale_price", "style", "vendor", "created_at")


def requested_product_limit(question: str) -> int | None:
    patterns = (
        r"\b(?:top|first)\s+(\d+)\b",
        r"\b(\d+)\s+(?:top\s+)?(?:products?|styles?)\b",
    )
    for pattern in patterns:
        match = re.search(pattern, question, re.IGNORECASE)
        if match:
            return int(match.group(1))
    return None


def _integer(value: Any, name: str, minimum: int, maximum: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer")
    if value < minimum or (maximum is not None and value > maximum):
        raise ValueError(f"{name} must be >= {minimum}" + (f" and <= {maximum}" if maximum else ""))
    return value


def query_products(args: dict[str, Any]) -> dict[str, Any]:
    # Reuse the same field meanings and formatting as the small product tool.
    from services.viktor_assistant import _compact_master_product_row, _product_days_from_question

    allowed = {"question", "limit", "offset", "days", "sort_by", "sort_dir", "vendor", "search", "styles"}
    if unknown := set(args) - allowed:
        raise ValueError("Unsupported arguments: " + ", ".join(sorted(unknown)))
    for key in ("question", "vendor", "search"):
        if key in args and (not isinstance(args[key], str) or len(args[key]) > 2000):
            raise ValueError(f"{key} must be a string of at most 2000 characters")
    question = args.get("question", "").strip()
    inferred_limit = requested_product_limit(question)
    requested = args.get("limit", DEFAULT_PRODUCTS if inferred_limit is None else inferred_limit)
    _integer(requested, "limit", 1)
    # Large requests remain pageable; never silently report the page as all results.
    limit = min(requested, MAX_PRODUCTS)
    offset = _integer(args.get("offset", 0), "offset", 0, 2**63 - 1)
    days = _integer(args.get("days", _product_days_from_question(question)), "days", 1)
    if days not in (30, 60, 90, 365):
        raise ValueError("days must be 30, 60, 90 or 365")
    lowered = question.casefold()
    default_sort = "sold"
    if "return rate" in lowered:
        default_sort = "return_rate"
    elif "return" in lowered:
        default_sort = "returns"
    elif "view" in lowered:
        default_sort = "views"
    elif any(term in lowered for term in ("inventory", "stock")) and not any(term in lowered for term in ("sold", "sales", "seller")):
        default_sort = "inventory"
    elif any(term in lowered for term in ("tdo", "the dress outlet", "retail sold")):
        default_sort = "retail_sold"
    sort_by = args.get("sort_by", default_sort)
    direction = args.get("sort_dir", "desc")
    if sort_by not in SORT_FIELDS or direction not in ("asc", "desc"):
        raise ValueError("Invalid sort_by or sort_dir")
    styles = args.get("styles", [])
    if not isinstance(styles, list) or len(styles) > MAX_PRODUCTS or any(
        not isinstance(style, str) or not style.strip() or len(style) > 100 for style in styles
    ):
        raise ValueError(f"styles must contain at most {MAX_PRODUCTS} non-empty style strings")

    uri = Path(settings.DATA_DB_PATH).resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=10.0)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        columns = dashboard_columns(conn)
        if not {"style", "vendor"} <= columns:
            raise ValueError("Product dashboard data is unavailable")

        def column(name: str) -> str:
            return f'"{name}"' if name in columns else "NULL"

        def number(name: str) -> str:
            return f"CAST(NULLIF({column(name)}, '') AS REAL)"

        metric_columns = {
            "sold": "sold_12" if days == 365 else f"units_sold_{days}d",
            "retail_sold": "merch_sold_12m" if days == 365 else f"merch_sold_{days}",
            "returns": f"units_returned_{90 if days == 365 else days}d",
            "return_rate": f"return_rate_{90 if days == 365 else days}d",
            "views": "view_12mnd" if days == 365 else f"pageviews_{days}d",
            "inventory": "total_inventory",
            "retail_price": "tdo_price",
        }
        expressions = {key: number(value) for key, value in metric_columns.items()}
        wdo, kos, im = (number(f"{store}_price") for store in ("wdo", "kos", "im"))
        expressions["wholesale_price"] = (
            f"CASE WHEN {wdo}>0 AND {kos}>0 THEN MIN({wdo},{kos}) "
            f"WHEN {wdo}>0 THEN {wdo} WHEN {kos}>0 THEN {kos} WHEN {im}>0 THEN {im} END"
        )
        expressions.update({key: column(key) for key in ("style", "vendor", "created_at")})
        if sort_by in metric_columns and metric_columns[sort_by] not in columns:
            raise ValueError(f"Saved data for {sort_by} in this period is unavailable")

        filters = [visible_sql(columns), "TRIM(COALESCE(style, '')) != ''"]
        params: list[Any] = []
        vendor = args.get("vendor", "").strip()
        search = args.get("search", "").strip()
        if vendor:
            filters.append("UPPER(TRIM(vendor)) = UPPER(?)")
            params.append(vendor)
        if search:
            search_columns = [name for name in ("style", "vendor", "tags", "title") if name in columns]
            filters.append("(" + " OR ".join(f"INSTR(LOWER(COALESCE({name}, '')), LOWER(?)) > 0" for name in search_columns) + ")")
            params.extend([search] * len(search_columns))
        if styles:
            filters.append("UPPER(TRIM(style)) IN (" + ",".join("?" for _ in styles) + ")")
            params.extend(style.strip().upper() for style in styles)

        # Duplicate vendor/store rows must not consume the per-page style allowance.
        # Prefer Master Products, with a stable tie-breaker before ranking/paging.
        row_id = '"id"' if "id" in columns else "rowid"
        cte = f"""WITH candidates AS (
            SELECT *, ROW_NUMBER() OVER (
                PARTITION BY UPPER(TRIM(style))
                ORDER BY CASE WHEN LOWER(TRIM(vendor))='master products' THEN 0 ELSE 1 END, {row_id}
            ) AS _style_rank FROM dashboard WHERE {' AND '.join(filters)}
        ), products AS (SELECT * FROM candidates WHERE _style_rank=1)"""
        # Count and page share one read transaction, even during a background sync.
        conn.execute("BEGIN")
        total = conn.execute(cte + " SELECT COUNT(*) FROM products", params).fetchone()[0]
        expression = expressions[sort_by]
        raw_rows = conn.execute(cte + f""" SELECT * FROM products
            ORDER BY ({expression}) IS NULL, ({expression}) {direction.upper()}, UPPER(TRIM(style)) ASC
            LIMIT ? OFFSET ?""", [*params, limit, offset]).fetchall()

    rows = []
    for raw in raw_rows:
        normalized = {key.lower(): raw[key] for key in raw.keys()}
        row = _compact_master_product_row(normalized, days=days)
        # Unknown data must not turn into an invented zero in a bulk response.
        for metric, source in metric_columns.items():
            output_key = "retail_value" if metric == "retail_price" else metric
            if normalized.get(source) in (None, ""):
                row[output_key] = None
        row["inventory_source"] = "dashboard"
        row["inventory_status"] = "saved_snapshot"
        row["returns_days"] = 90 if days == 365 else days
        rows.append(row)
    has_more = offset + len(rows) < total
    return {
        "question": question,
        "days": days,
        "sold_scope": "all stores; retail_sold is TDO",
        "sort_by": sort_by,
        "sort_dir": direction,
        "filters": {"vendor": vendor or None, "search": search or None, "styles": styles},
        "requested_limit": requested,
        "limit": limit,
        "offset": offset,
        "total_matching": total,
        "returned_count": len(rows),
        "has_more": has_more,
        "next_offset": offset + len(rows) if has_more else None,
        "products": rows,
        "note": "Saved dashboard data; one row per style, preferring Master Products. Inventory is the saved dashboard stock, not a live Shopify check. For 12m queries, returns and return_rate use 90 days because annual return metrics are unavailable. Use explicit filters and sort parameters for precise queries.",
    }
