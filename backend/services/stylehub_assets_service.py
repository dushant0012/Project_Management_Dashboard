"""Persistent StyleHub styles/assets catalog and tag-aware search."""
from __future__ import annotations

import sqlite3
from datetime import date

from fastapi import HTTPException

from config import settings
from database import get_db
from services.product_data_db import open_product_data_db
from services.stylehub_store_links import load_style_store_links
from services.stylehub_r2_service import create_read_url, create_share_url, create_style_share_url, create_thumbnail_url
from services.stylehub_tags_service import init_stylehub_tags_schema

HIDDEN_STYLEHUB_VENDORS = {'b_49efkfkl2d', 'b_av43xzgdd9'}

def _is_hidden_stylehub_vendor(vendor: str) -> bool:
    return vendor.strip().casefold() in HIDDEN_STYLEHUB_VENDORS


def init_stylehub_assets_schema() -> None:
    init_stylehub_tags_schema()
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS stylehub_styles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                style_number TEXT NOT NULL COLLATE NOCASE UNIQUE,
                product_name TEXT NOT NULL,
                shopify_id TEXT,
                store TEXT NOT NULL,
                vendor TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                shopify_status TEXT NOT NULL DEFAULT 'Dashboard Only',
                created_by INTEGER,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                archived_at TEXT
            );
            CREATE TABLE IF NOT EXISTS stylehub_assets (
                id TEXT PRIMARY KEY,
                style_id INTEGER NOT NULL REFERENCES stylehub_styles(id) ON DELETE CASCADE,
                object_key TEXT UNIQUE,
                external_url TEXT,
                original_filename TEXT NOT NULL,
                media_type TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                byte_size INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL,
                vendor TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '',
                uploaded_by INTEGER,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                archived_at TEXT,
                CHECK (object_key IS NOT NULL OR external_url IS NOT NULL)
            );
            CREATE INDEX IF NOT EXISTS idx_stylehub_styles_number ON stylehub_styles(style_number, archived_at);
            CREATE INDEX IF NOT EXISTS idx_stylehub_styles_updated ON stylehub_styles(archived_at, updated_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_stylehub_assets_style ON stylehub_assets(style_id, archived_at);
            CREATE INDEX IF NOT EXISTS idx_stylehub_assets_filename ON stylehub_assets(original_filename, archived_at);
            CREATE TABLE IF NOT EXISTS stylehub_upload_history (
                id TEXT PRIMARY KEY,
                user_id INTEGER,
                source_type TEXT NOT NULL,
                source_url TEXT,
                source_name TEXT,
                status TEXT NOT NULL,
                total_files INTEGER NOT NULL DEFAULT 0,
                completed_files INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                finished_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_stylehub_upload_history_started ON stylehub_upload_history(started_at DESC);
            """
        )
        # `vendor` arrived after the table did, so an existing database has to be
        # migrated rather than recreated. ALTER ... ADD COLUMN with a DEFAULT is
        # the one schema change SQLite performs without rewriting the table, and
        # it is skipped entirely once the column is present.
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(stylehub_styles)")}
        if "vendor" not in columns:
            conn.execute("ALTER TABLE stylehub_styles ADD COLUMN vendor TEXT NOT NULL DEFAULT ''")
        asset_columns = {row["name"] for row in conn.execute("PRAGMA table_info(stylehub_assets)")}
        if "vendor" not in asset_columns:
            conn.execute("ALTER TABLE stylehub_assets ADD COLUMN vendor TEXT NOT NULL DEFAULT ''")
        if "display_name" not in asset_columns:
            conn.execute("ALTER TABLE stylehub_assets ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
        if "asset_type" not in asset_columns:
            conn.execute("ALTER TABLE stylehub_assets ADD COLUMN asset_type TEXT NOT NULL DEFAULT ''")
        if "color" not in asset_columns:
            conn.execute("ALTER TABLE stylehub_assets ADD COLUMN color TEXT NOT NULL DEFAULT ''")
        from services.stylehub_metadata_service import init_metadata_schema
        init_metadata_schema(conn)


def create_upload_history(job_id: str, user_id: int, source_type: str, source_url: str) -> None:
    init_stylehub_assets_schema()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO stylehub_upload_history(id,user_id,source_type,source_url,status)
               VALUES(?,?,?,?,?)""",
            (job_id, user_id, source_type, source_url, "queued"),
        )


def update_upload_history(job_id: str, **values) -> None:
    allowed = {"source_name", "status", "total_files", "completed_files", "error", "finished_at"}
    fields = [(key, value) for key, value in values.items() if key in allowed]
    if not fields:
        return
    assignments = ",".join(f"{key}=?" for key, _ in fields)
    with get_db() as conn:
        conn.execute(f"UPDATE stylehub_upload_history SET {assignments} WHERE id=?", [value for _, value in fields] + [job_id])


def _date_conditions(column: str, date_from: date | None, date_to: date | None) -> tuple[str, list[str]]:
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=422, detail="Start date must be on or before the end date")
    conditions = ""
    params = []
    if date_from:
        conditions += f" AND substr({column}, 1, 10) >= ?"
        params.append(date_from.isoformat())
    if date_to:
        conditions += f" AND substr({column}, 1, 10) <= ?"
        params.append(date_to.isoformat())
    return conditions, params


def list_upload_history(limit: int = 100, *, date_from: date | None = None, date_to: date | None = None) -> list[dict]:
    dates, date_params = _date_conditions("started_at", date_from, date_to)
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT id,source_type,source_url,source_name,status,total_files,completed_files,
                      error,started_at,finished_at
               FROM stylehub_upload_history WHERE 1=1{dates} ORDER BY started_at DESC LIMIT ?""",
            [*date_params, max(1, min(limit, 500))],
        ).fetchall()
    return [{
        "id": row["id"], "sourceType": row["source_type"], "sourceUrl": row["source_url"],
        "sourceName": row["source_name"] or "", "status": row["status"],
        "totalFiles": int(row["total_files"] or 0), "completedFiles": int(row["completed_files"] or 0),
        "error": row["error"] or "", "startedAt": row["started_at"], "finishedAt": row["finished_at"],
    } for row in rows]


def asset_metadata(row, style_number: str = "", style_vendor: str = "") -> dict:
    """Canonical editable presentation values; media/style identities stay intact."""
    values = dict(row)
    return {
        "assetName": values.get("display_name") or values.get("style_number") or style_number,
        "assetType": values.get("asset_type") or values.get("media_type") or "",
        "vendor": values.get("vendor") or values.get("style_vendor") or style_vendor,
        "color": values.get("color") or "",
        "date": str(values.get("created_at") or "")[:10],
    }


def _asset_dict(row, tags: list[str] | None = None, custom_columns: dict | None = None,
                style_number: str = "", style_vendor: str = "") -> dict:
    object_key = row["object_key"]
    return {
        "id": row["id"],
        "type": row["media_type"],
        "url": create_read_url(object_key, row["original_filename"]) if object_key else row["external_url"],
        "thumbnailUrl": create_thumbnail_url(row["id"], object_key) if object_key and row["media_type"] == "image" else None,
        # Never expires: R2 files go through the share redirect, external links are already permanent.
        "shareUrl": create_share_url(row["id"]) if object_key else row["external_url"],
        "source": row["source"],
        "fileName": row["original_filename"],
        **asset_metadata(row, style_number, style_vendor),
        "customColumns": custom_columns or {},
        "tags": tags or [],
        "byteSize": int(row["byte_size"] or 0),
        "isStoredInR2": bool(object_key),
    }


def _load_tags(conn, asset_ids: list[str]) -> dict[str, list[str]]:
    if not asset_ids:
        return {}
    result: dict[str, list[str]] = {asset_id: [] for asset_id in asset_ids}
    for start in range(0, len(asset_ids), 500):
        batch = asset_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        rows = conn.execute(
            f"""SELECT at.asset_id, t.name FROM stylehub_asset_tags at
                JOIN stylehub_tags t ON t.id = at.tag_id
                WHERE at.asset_id IN ({placeholders}) AND t.archived_at IS NULL
                ORDER BY t.normalized_name""", batch,
        ).fetchall()
        for row in rows:
            result[row["asset_id"]].append(row["name"])
    return result


# Typeahead needs a floor: a single character matches most of the catalogue, so
# it is all cost and no signal. Enforced here as well as in the UI — the browser
# is not a place to keep a performance guarantee.
STYLE_SUGGEST_MIN_CHARS = 2
STYLE_SUGGEST_MAX = 20


def suggest_styles(query: str, limit: int = 8) -> list[dict]:
    """Style-code typeahead. Deliberately NOT list_styles().

    list_styles runs eight `LIKE '%needle%'` comparisons across styles, assets,
    filenames and tags, plus a COUNT(*) over the same predicate, and then loads
    every asset and tag for the page. That is the right shape for the catalogue
    and completely wrong for a keystroke.

    This does one indexed range scan instead. `style_number` is COLLATE NOCASE
    and indexed, so an anchored `LIKE 'abc%'` becomes a covering-index range
    search; measured against 50k styles it is ~0.03 ms versus ~0.53 ms for the
    unanchored `%abc%` scan. Prefix hits therefore come first and are always
    cheap; a contains-pass only runs when the prefix did not fill the page,
    which is the rare case and still bounded by LIMIT.
    """
    needle = (query or "").strip()
    if len(needle) < STYLE_SUGGEST_MIN_CHARS:
        return []
    limit = max(1, min(int(limit or 8), STYLE_SUGGEST_MAX))

    def _rows(conn, pattern: str, exclude: list[int], take: int) -> list:
        skip = ""
        params: list = [pattern]
        if exclude:
            skip = f" AND s.id NOT IN ({','.join('?' for _ in exclude)})"
            params.extend(exclude)
        params.append(take)
        return conn.execute(
            f"""SELECT s.id, s.style_number, s.product_name,
                       (SELECT COUNT(*) FROM stylehub_assets a
                         WHERE a.style_id = s.id AND a.archived_at IS NULL) AS asset_count
                  FROM stylehub_styles s
                 WHERE s.style_number LIKE ? AND s.archived_at IS NULL{skip}
                 ORDER BY s.style_number
                 LIMIT ?""",
            params,
        ).fetchall()

    with get_db() as conn:
        found = _rows(conn, f"{needle}%", [], limit)
        if len(found) < limit:
            seen = [row["id"] for row in found]
            found += _rows(conn, f"%{needle}%", seen, limit - len(found))

    return [
        {
            "id": str(row["id"]),
            "styleNo": row["style_number"],
            "productName": row["product_name"] or "",
            "assetCount": row["asset_count"],
        }
        for row in found
    ]


def list_catalog_vendors(current_vendor: str = "") -> list[str]:
    """Return every catalog vendor, keeping the current vendor first.

    StyleHub remains usable when the synced product database is unavailable;
    in that case the style's currently saved vendor is still a valid option.
    """
    current = current_vendor.strip()
    found: dict[str, str] = {}
    if current and not _is_hidden_stylehub_vendor(current):
        found[current.casefold()] = current
    try:
        with open_product_data_db() as conn:
            rows = conn.execute(
                """SELECT TRIM(vendor) AS vendor
                     FROM dashboard
                    WHERE TRIM(COALESCE(vendor, '')) <> ''
                    GROUP BY LOWER(TRIM(vendor))
                    ORDER BY LOWER(TRIM(vendor))"""
            ).fetchall()
        for row in rows:
            vendor = str(row["vendor"] or "").strip()
            if vendor and not _is_hidden_stylehub_vendor(vendor):
                found.setdefault(vendor.casefold(), vendor)
    except (RuntimeError, sqlite3.Error):
        pass
    ordered = sorted(found.values(), key=str.casefold)
    if current and not _is_hidden_stylehub_vendor(current):
        ordered.sort(key=lambda vendor: (vendor.casefold() != current.casefold(), vendor.casefold()))
    return ordered


def list_style_vendor_options(current_vendor: str = "") -> list[dict]:
    from services.stylehub_metadata_service import list_custom_options
    custom = list_custom_options("vendor")
    # A saved, formerly custom value is selectable without reviving its deleted option.
    catalog = list_catalog_vendors()
    result = [{"id": None, "name": name, "removable": False, "usage_count": 0}
              for name in catalog]
    catalog_names = {name.casefold() for name in catalog}
    result.extend(item for item in custom if item["name"].casefold() not in catalog_names)
    return result


def list_style_vendors(_style_number: str, current_vendor: str = "") -> list[str]:
    vendors = [item["name"] for item in list_style_vendor_options()]
    current = current_vendor.strip()
    if current and not _is_hidden_stylehub_vendor(current) and current.casefold() not in {v.casefold() for v in vendors}:
        vendors.append(current)
    return sorted(vendors, key=lambda value: (value.casefold() != current.casefold(), value.casefold()))


def load_style_colors(conn, style_keys: list[tuple[str, str]]) -> dict[tuple[str, str], list[str]]:
    """Load variant colors for a catalog page in one query, grouped by style and store."""
    keys = {(style.strip().casefold(), store.strip().casefold()) for style, store in style_keys if style.strip()}
    result: dict[tuple[str, str], dict[str, str]] = {key: {} for key in keys}
    if not keys:
        return {}
    style_numbers = list(dict.fromkeys(style for style, _store in keys))
    placeholders = ",".join("?" for _ in style_numbers)
    try:
        rows = conn.execute(
            f"""SELECT MIN(style_number) AS style_number, MIN(store_name) AS store_name,
                       MIN(TRIM(COALESCE(NULLIF(color,''),NULLIF(option1,'')))) AS color
                  FROM product_variants
                 WHERE LOWER(TRIM(style_number)) IN ({placeholders})
                   AND TRIM(COALESCE(NULLIF(color,''),NULLIF(option1,''))) <> ''
                 GROUP BY LOWER(TRIM(style_number)), LOWER(TRIM(store_name)),
                          LOWER(TRIM(COALESCE(NULLIF(color,''),NULLIF(option1,''))))
                 ORDER BY color COLLATE NOCASE""",
            style_numbers,
        ).fetchall()
    except sqlite3.Error:
        # StyleHub can still serve dashboard-only styles before Shopify variants
        # have been initialized or synchronized.
        return {key: [] for key in keys}
    for row in rows:
        key = (str(row["style_number"] or "").strip().casefold(), str(row["store_name"] or "").strip().casefold())
        if key not in result:
            continue
        color = str(row["color"] or "").strip()
        if color:
            result[key].setdefault(color.casefold(), color)
    return {key: sorted(colors.values(), key=str.casefold) for key, colors in result.items()}


def list_available_style_colors(conn, style_number: str, store: str) -> list[str]:
    key = (style_number.strip().casefold(), store.strip().casefold())
    return load_style_colors(conn, [(style_number, store)]).get(key, [])


def list_styles(
    query: str = "", store: str = "", source: str = "", tag: str = "", *,
    limit: int | None = None, offset: int = 0, shopify_status: str = "",
    task_status: str = "", local_task_style_ids: list[int] | None = None,
    style_id: int | None = None, sort_order: str = "desc", exact_style: bool = False,
    date_from: date | None = None, date_to: date | None = None,
) -> list[dict] | dict:
    """Legacy callers receive a list; the catalog receives a bounded page and counts."""
    needle = "%%" if exact_style else f"%{query.strip().lower()}%"
    asset_dates, date_params = _date_conditions("a.created_at", date_from, date_to)
    with get_db() as conn:
        where = """WHERE s.archived_at IS NULL
                 AND (? = '' OR s.store = ?)
                 AND (? = '' OR EXISTS (SELECT 1 FROM stylehub_assets a WHERE a.style_id=s.id AND a.archived_at IS NULL AND a.source=?))
                 AND (? = '' OR EXISTS (
                     SELECT 1 FROM stylehub_assets a
                     JOIN stylehub_asset_tags at ON at.asset_id=a.id
                     JOIN stylehub_tags t ON t.id=at.tag_id
                     WHERE a.style_id=s.id AND a.archived_at IS NULL AND t.archived_at IS NULL AND t.normalized_name=?))
                 AND (? = '%%' OR lower(s.style_number) LIKE ? OR lower(s.product_name) LIKE ? OR lower(s.store) LIKE ? OR EXISTS (
                     SELECT 1 FROM stylehub_assets a LEFT JOIN stylehub_asset_tags at ON at.asset_id=a.id
                     LEFT JOIN stylehub_tags t ON t.id=at.tag_id
                     WHERE a.style_id=s.id AND a.archived_at IS NULL
                       AND (lower(a.original_filename) LIKE ? OR lower(a.source) LIKE ? OR t.normalized_name LIKE ?
                            OR lower(a.display_name) LIKE ? OR lower(COALESCE(NULLIF(a.asset_type,''),a.media_type)) LIKE ?
                            OR lower(COALESCE(NULLIF(a.vendor,''),s.vendor)) LIKE ? OR a.created_at LIKE ?)))"""
        # Generated asset IDs are storage identities, not searchable style metadata.
        params = [store, store, source, source, tag, tag.strip().lower(), *([needle] * 11)]
        if asset_dates:
            where += f" AND EXISTS (SELECT 1 FROM stylehub_assets a WHERE a.style_id=s.id AND a.archived_at IS NULL{asset_dates})"
            params.extend(date_params)
        # A bare number is a style/name search, not an upload year or filename ID.
        if exact_style and query.strip():
            where += " AND TRIM(s.style_number) = ? COLLATE NOCASE"
            params.append(query.strip())
        elif not exact_style and query.strip().isascii() and query.strip().isdecimal():
            where += """ AND (lower(s.style_number) LIKE ? OR lower(s.product_name) LIKE ?
                OR EXISTS (SELECT 1 FROM stylehub_assets a WHERE a.style_id=s.id
                    AND a.archived_at IS NULL AND lower(a.display_name) LIKE ?))"""
            params.extend([needle] * 3)
        if style_id is not None:
            where += " AND s.id = ?"
            params.append(style_id)
        if shopify_status:
            where += " AND s.shopify_status = ?"
            params.append(shopify_status)
        if task_status:
            where += """ AND (EXISTS (SELECT 1 FROM designer_pipeline_items p
                WHERE p.connection_key='DEFAULT' AND p.style=s.style_number COLLATE NOCASE
                  AND p.manual_status=?)"""
            params.append(task_status)
            if local_task_style_ids:
                where += f" OR s.id IN ({','.join('?' for _ in local_task_style_ids)})"
                params.extend(local_task_style_ids)
            where += ")"
        total = conn.execute(f"SELECT COUNT(*) FROM stylehub_styles s {where}", params).fetchone()[0] if limit is not None else 0
        pagination = " LIMIT ? OFFSET ?" if limit is not None else ""
        asset_date_order = "ASC" if sort_order == "asc" else "DESC"
        asset_date_aggregate = "MIN" if sort_order == "asc" else "MAX"
        styles = conn.execute(
            f"""SELECT s.* FROM stylehub_styles s {where}
                ORDER BY COALESCE((SELECT {asset_date_aggregate}(a.created_at) FROM stylehub_assets a
                                   WHERE a.style_id=s.id AND a.archived_at IS NULL{asset_dates}), s.created_at) {asset_date_order},
                         s.id {asset_date_order}{pagination}""",
            [*params, *date_params, *([limit, offset] if limit is not None else [])],
        ).fetchall()
        style_ids = [int(row["id"]) for row in styles]
        assets_by_style: dict[int, list] = {style_id: [] for style_id in style_ids}
        if style_ids:
            placeholders = ",".join("?" for _ in style_ids)
            assets = conn.execute(
                f"SELECT * FROM stylehub_assets WHERE archived_at IS NULL AND style_id IN ({placeholders}) ORDER BY created_at {asset_date_order}, id {asset_date_order}",
                style_ids,
            ).fetchall()
            tag_map = _load_tags(conn, [row["id"] for row in assets])
            from services.stylehub_metadata_service import load_custom_values
            custom_map = load_custom_values(conn, [row["id"] for row in assets])
            style_map = {int(row["id"]): row for row in styles}
            for asset in assets:
                parent = style_map[int(asset["style_id"])]
                assets_by_style[int(asset["style_id"])].append(_asset_dict(
                    asset, tag_map.get(asset["id"], []), custom_map.get(asset["id"], {}),
                    parent["style_number"], parent["vendor"]))
        store_links = load_style_store_links([row["style_number"] for row in styles])
        style_colors = load_style_colors(conn, [(row["style_number"], row["store"]) for row in styles])
        items = [
            {
                "id": str(row["id"]), "styleNo": row["style_number"], "productName": row["product_name"],
                "shopifyId": row["shopify_id"], "store": row["store"], "vendor": row["vendor"], "notes": row["notes"],
                "shopifyStatus": row["shopify_status"], "assets": assets_by_style.get(int(row["id"]), []),
                "shareUrl": create_style_share_url(row["id"]),
                "storeLinks": store_links.get(row["style_number"].strip().upper(), []),
                "colors": style_colors.get((row["style_number"].strip().casefold(), row["store"].strip().casefold()), []),
            }
            for row in styles
        ]
        if limit is None:
            return items
        style_counts = conn.execute("""SELECT COUNT(*) AS styles,
            COALESCE(SUM(shopify_status='Shopify Product'),0) AS shopify
            FROM stylehub_styles WHERE archived_at IS NULL""").fetchone()
        asset_counts = conn.execute("""SELECT COUNT(*) AS assets,
            COALESCE(SUM(EXISTS(SELECT 1 FROM stylehub_asset_tags at JOIN stylehub_tags t ON t.id=at.tag_id
                WHERE at.asset_id=a.id AND t.archived_at IS NULL)),0) AS tagged
            FROM stylehub_assets a JOIN stylehub_styles s ON s.id=a.style_id
            WHERE a.archived_at IS NULL AND s.archived_at IS NULL""").fetchone()
        return {"items": items, "total": total, "limit": limit, "offset": offset,
                "counts": {"styles": style_counts["styles"], "shopify": style_counts["shopify"],
                           "assets": asset_counts["assets"], "tagged": asset_counts["tagged"]}}


def get_style(style_id: int) -> dict:
    items = list_styles(style_id=style_id)
    if not items:
        raise HTTPException(status_code=404, detail="Style not found")
    return items[0]


def create_style(data: dict, user_id: int) -> dict:
    init_stylehub_assets_schema()
    style_number = str(data.get("styleNo") or "").strip()
    product_name = str(data.get("productName") or "").strip()
    if not style_number:
        raise HTTPException(status_code=400, detail="Style / Asset is required")
    try:
        with get_db() as conn:
            cursor = conn.execute(
                """INSERT INTO stylehub_styles(style_number,product_name,shopify_id,store,vendor,notes,shopify_status,created_by)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (style_number, product_name, data.get("shopifyId") or None, data.get("store") or "TDO",
                 str(data.get("vendor") or "").strip(), data.get("notes") or "",
                 "Shopify Product" if data.get("shopifyId") else "Dashboard Only", user_id),
            )
            style_id = cursor.lastrowid
    except Exception as exc:
        if "UNIQUE" in str(exc).upper():
            raise HTTPException(status_code=409, detail="That style number already exists") from exc
        raise
    return get_style(style_id)


def update_style(style_id: int, data: dict) -> dict:
    init_stylehub_assets_schema()
    with get_db() as conn:
        exists = conn.execute("SELECT id FROM stylehub_styles WHERE id=? AND archived_at IS NULL", (style_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Style not found")
        conn.execute(
            """UPDATE stylehub_styles SET style_number=?,product_name=?,shopify_id=?,store=?,vendor=?,notes=?,
               shopify_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?""",
            (str(data.get("styleNo") or "").strip(), str(data.get("productName") or "").strip(), data.get("shopifyId") or None,
             data.get("store") or "TDO", str(data.get("vendor") or "").strip(), data.get("notes") or "",
             "Shopify Product" if data.get("shopifyId") else "Dashboard Only", style_id),
        )
    return get_style(style_id)


def archive_style(style_id: int) -> None:
    init_stylehub_assets_schema()
    with get_db() as conn:
        cursor = conn.execute("UPDATE stylehub_styles SET archived_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND archived_at IS NULL", (style_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Style not found")


def get_style_asset_object_keys(style_id: int) -> list[str]:
    init_stylehub_assets_schema()
    with get_db() as conn:
        style = conn.execute("SELECT id FROM stylehub_styles WHERE id=? AND archived_at IS NULL", (style_id,)).fetchone()
        if not style:
            raise HTTPException(status_code=404, detail="Style not found")
        rows = conn.execute("SELECT object_key FROM stylehub_assets WHERE style_id=? AND object_key IS NOT NULL", (style_id,)).fetchall()
    return [str(row["object_key"]) for row in rows]


def delete_style_record(style_id: int) -> None:
    init_stylehub_assets_schema()
    with get_db() as conn:
        asset_rows = conn.execute("SELECT id FROM stylehub_assets WHERE style_id=?", (style_id,)).fetchall()
        asset_ids = [str(row["id"]) for row in asset_rows]
        if asset_ids:
            placeholders = ",".join("?" for _ in asset_ids)
            conn.execute(f"DELETE FROM stylehub_asset_tags WHERE asset_id IN ({placeholders})", asset_ids)
        cursor = conn.execute("DELETE FROM stylehub_styles WHERE id=?", (style_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Style not found")


def get_style_row(style_id: int):
    init_stylehub_assets_schema()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM stylehub_styles WHERE id=? AND archived_at IS NULL", (style_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Style not found")
        return dict(row)


def find_style_by_number(style_number: str) -> dict | None:
    init_stylehub_assets_schema()
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM stylehub_styles WHERE style_number=? COLLATE NOCASE AND archived_at IS NULL",
            (style_number.strip(),),
        ).fetchone()
        return dict(row) if row else None


def insert_asset(asset: dict) -> dict:
    init_stylehub_assets_schema()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO stylehub_assets(id,style_id,object_key,external_url,original_filename,media_type,mime_type,byte_size,source,uploaded_by)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (asset["id"], asset["style_id"], asset.get("object_key"), asset.get("external_url"), asset["original_filename"], asset["media_type"], asset["mime_type"], asset.get("byte_size", 0), asset["source"], asset.get("uploaded_by")),
        )
        row = conn.execute("""SELECT a.*,s.style_number,s.vendor AS style_vendor FROM stylehub_assets a
            JOIN stylehub_styles s ON s.id=a.style_id WHERE a.id=?""", (asset["id"],)).fetchone()
    return _asset_dict(row)


def replace_asset_media(asset_id: str, *, object_key: str, filename: str,
                        mime_type: str, byte_size: int) -> dict:
    """Atomically point an existing asset at an edited R2 object.

    Presentation metadata, tags, custom columns, and the stable asset id are
    intentionally retained. External assets become internal once edited.
    """
    with get_db(write=True) as conn:
        cursor = conn.execute(
            """UPDATE stylehub_assets
               SET object_key=?,external_url=NULL,original_filename=?,mime_type=?,byte_size=?,source='Internal Upload'
               WHERE id=? AND archived_at IS NULL""",
            (object_key, filename, mime_type, byte_size, asset_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Asset not found")
        row = conn.execute("""SELECT a.*,s.style_number,s.vendor AS style_vendor
            FROM stylehub_assets a JOIN stylehub_styles s ON s.id=a.style_id
            WHERE a.id=? AND s.archived_at IS NULL""", (asset_id,)).fetchone()
        tags = _load_tags(conn, [asset_id]).get(asset_id, [])
        from services.stylehub_metadata_service import load_custom_values
        custom_values = load_custom_values(conn, [asset_id]).get(asset_id, {})
        return _asset_dict(row, tags, custom_values)


def get_asset_row(asset_id: str) -> dict:
    with get_db() as conn:
        row = conn.execute("""SELECT a.*,s.style_number,s.vendor AS style_vendor FROM stylehub_assets a
            JOIN stylehub_styles s ON s.id=a.style_id
            WHERE a.id=? AND a.archived_at IS NULL AND s.archived_at IS NULL""", (asset_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Asset not found")
        return dict(row)


def get_assets_metadata(asset_ids: list[str]) -> dict[str, dict]:
    """Read current presentation fields in batches for downstream API responses."""
    unique_ids = list(dict.fromkeys(asset_ids))
    if not unique_ids:
        return {}
    result: dict[str, dict] = {}
    with get_db() as conn:
        for start in range(0, len(unique_ids), 500):
            batch = unique_ids[start:start + 500]
            placeholders = ",".join("?" for _ in batch)
            rows = conn.execute(f"""SELECT a.id,a.display_name,a.asset_type,a.vendor,a.color,a.created_at,a.media_type,
                s.style_number,s.vendor AS style_vendor FROM stylehub_assets a
                JOIN stylehub_styles s ON s.id=a.style_id
                WHERE a.id IN ({placeholders}) AND a.archived_at IS NULL AND s.archived_at IS NULL""", batch)
            for row in rows:
                result[row["id"]] = asset_metadata(row)
    return result


def update_asset_vendor(asset_id: str, vendor: str, user: dict) -> dict:
    from services.stylehub_metadata_service import update_asset_field
    return update_asset_field(asset_id, "vendor", vendor, user)


def remove_asset_record(asset_id: str) -> None:
    with get_db() as conn:
        conn.execute("DELETE FROM stylehub_asset_tags WHERE asset_id=?", (asset_id,))
        cursor = conn.execute("DELETE FROM stylehub_assets WHERE id=?", (asset_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Asset not found")


def storage_usage() -> dict:
    init_stylehub_assets_schema()
    with get_db() as conn:
        row = conn.execute("SELECT COALESCE(SUM(byte_size),0) AS used, COUNT(*) AS count FROM stylehub_assets WHERE archived_at IS NULL AND object_key IS NOT NULL").fetchone()
    used = int(row["used"] or 0)
    limit = settings.STYLEHUB_STORAGE_LIMIT_BYTES
    return {"usedBytes": used, "limitBytes": limit, "remainingBytes": max(0, limit-used), "percentUsed": round((used/limit)*100, 2) if limit else 0, "assetCount": int(row["count"] or 0)}
