"""StyleHub-owned reusable tags and asset/tag relationships.

This module deliberately has no dependency on Drive, Cloudflare, Shopify, or
Task Tracker. ``asset_id`` is the stable StyleHub identifier; a later media
service can map that identifier to any storage provider without migrating tags.
"""
from __future__ import annotations

import re
from typing import Iterable

from fastapi import HTTPException

from database import get_db

MAX_TAG_NAME_LENGTH = 100
MAX_TAGS_PER_ASSET = 100
MAX_BULK_ASSETS = 250


def normalize_tag_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).lower()


def clean_tag_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip())


def validate_asset_id(asset_id: str) -> str:
    value = (asset_id or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="Asset id is required")
    if len(value) > 255:
        raise HTTPException(status_code=400, detail="Asset id cannot exceed 255 characters")
    return value


def validate_tag_names(tags: Iterable[str]) -> list[str]:
    unique: dict[str, str] = {}
    for raw in tags:
        clean = clean_tag_name(raw)
        normalized = normalize_tag_name(clean)
        if not normalized:
            continue
        if len(clean) > MAX_TAG_NAME_LENGTH:
            raise HTTPException(status_code=400, detail=f"Tag names cannot exceed {MAX_TAG_NAME_LENGTH} characters")
        unique.setdefault(normalized, clean)
    if len(unique) > MAX_TAGS_PER_ASSET:
        raise HTTPException(status_code=400, detail=f"Assets can have at most {MAX_TAGS_PER_ASSET} tags")
    return list(unique.values())


def init_stylehub_tags_schema() -> None:
    """Idempotent schema initialization, matching the repository's SQLite style."""
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS stylehub_tags (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                name            TEXT NOT NULL,
                normalized_name TEXT NOT NULL UNIQUE,
                category        TEXT,
                color           TEXT,
                usage_count     INTEGER NOT NULL DEFAULT 0,
                created_by      INTEGER,
                created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                archived_at     TEXT
            );

            CREATE TABLE IF NOT EXISTS stylehub_asset_tags (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id     TEXT NOT NULL,
                style_number TEXT,
                tag_id       INTEGER NOT NULL REFERENCES stylehub_tags(id) ON DELETE CASCADE,
                assigned_by  INTEGER,
                assigned_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(asset_id, tag_id)
            );

            CREATE INDEX IF NOT EXISTS idx_stylehub_tags_search
                ON stylehub_tags(normalized_name, archived_at);
            CREATE INDEX IF NOT EXISTS idx_stylehub_tags_active_usage
                ON stylehub_tags(archived_at, usage_count, normalized_name);
            CREATE INDEX IF NOT EXISTS idx_stylehub_asset_tags_asset
                ON stylehub_asset_tags(asset_id);
            CREATE INDEX IF NOT EXISTS idx_stylehub_asset_tags_style
                ON stylehub_asset_tags(style_number);
            CREATE INDEX IF NOT EXISTS idx_stylehub_asset_tags_tag
                ON stylehub_asset_tags(tag_id);
            """
        )


def _tag_dict(row) -> dict:
    return {
        "id": int(row["id"]),
        "name": row["name"],
        "normalizedName": row["normalized_name"],
        "category": row["category"],
        "color": row["color"],
        "usageCount": int(row["usage_count"] or 0),
    }


def search_tags(query: str = "", limit: int = 25) -> list[dict]:
    normalized = normalize_tag_name(query)
    with get_db() as conn:
        if not normalized:
            rows = conn.execute(
                """
                SELECT id, name, normalized_name, category, color, usage_count
                FROM stylehub_tags
                WHERE archived_at IS NULL
                ORDER BY usage_count DESC, normalized_name ASC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, name, normalized_name, category, color, usage_count
                FROM stylehub_tags
                WHERE archived_at IS NULL
                  AND normalized_name LIKE ?
                ORDER BY
                    CASE WHEN normalized_name = ? THEN 0
                         WHEN normalized_name LIKE ? THEN 1
                         ELSE 2 END,
                    usage_count DESC,
                    normalized_name ASC
                LIMIT ?
                """,
                (f"%{normalized}%", normalized, f"{normalized}%", limit),
            ).fetchall()
    return [_tag_dict(row) for row in rows]


def create_tag(name: str, user_id: int, category: str | None = None, color: str | None = None) -> dict:
    init_stylehub_tags_schema()
    clean = validate_tag_names([name])
    if not clean:
        raise HTTPException(status_code=400, detail="Tag name is required")
    display_name = clean[0]
    normalized = normalize_tag_name(display_name)
    category = clean_tag_name(category or "") or None
    color = clean_tag_name(color or "") or None
    with get_db() as conn:
        existing = conn.execute(
            "SELECT * FROM stylehub_tags WHERE normalized_name = ?",
            (normalized,),
        ).fetchone()
        if existing:
            if existing["archived_at"] is not None:
                conn.execute(
                    """UPDATE stylehub_tags
                       SET name = ?, category = ?, color = ?, archived_at = NULL,
                           updated_at = CURRENT_TIMESTAMP
                       WHERE id = ?""",
                    (display_name, category, color, existing["id"]),
                )
            row = conn.execute("SELECT * FROM stylehub_tags WHERE id = ?", (existing["id"],)).fetchone()
            return _tag_dict(row)
        cursor = conn.execute(
            """INSERT INTO stylehub_tags
               (name, normalized_name, category, color, created_by)
               VALUES (?, ?, ?, ?, ?)""",
            (display_name, normalized, category, color, user_id),
        )
        row = conn.execute("SELECT * FROM stylehub_tags WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return _tag_dict(row)


def get_asset_tags(asset_id: str) -> list[dict]:
    init_stylehub_tags_schema()
    clean_asset_id = validate_asset_id(asset_id)
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT t.id, t.name, t.normalized_name, t.category, t.color, t.usage_count
            FROM stylehub_asset_tags at
            JOIN stylehub_tags t ON t.id = at.tag_id
            WHERE at.asset_id = ? AND t.archived_at IS NULL
            ORDER BY t.normalized_name ASC
            """,
            (clean_asset_id,),
        ).fetchall()
    return [_tag_dict(row) for row in rows]


def replace_tags_for_assets(
    asset_ids: list[str],
    tag_names: list[str],
    user_id: int,
    style_number: str | None = None,
) -> dict | list[dict]:
    init_stylehub_tags_schema()
    unique_assets: list[str] = []
    seen: set[str] = set()
    for raw in asset_ids:
        asset_id = validate_asset_id(raw)
        if asset_id not in seen:
            seen.add(asset_id)
            unique_assets.append(asset_id)
    if not unique_assets:
        raise HTTPException(status_code=400, detail="At least one asset id is required")
    if len(unique_assets) > MAX_BULK_ASSETS:
        raise HTTPException(status_code=400, detail=f"Cannot update more than {MAX_BULK_ASSETS} assets at once")

    names = validate_tag_names(tag_names)
    normalized = {normalize_tag_name(name): name for name in names}
    clean_style_number = clean_tag_name(style_number or "") or None

    with get_db() as conn:
        asset_placeholders = ",".join("?" for _ in unique_assets)
        old_rows = conn.execute(
            f"SELECT DISTINCT tag_id FROM stylehub_asset_tags WHERE asset_id IN ({asset_placeholders})",
            tuple(unique_assets),
        ).fetchall()
        changed_tag_ids = {int(row["tag_id"]) for row in old_rows}

        tag_ids: list[int] = []
        for norm, display in normalized.items():
            row = conn.execute(
                "SELECT id, archived_at FROM stylehub_tags WHERE normalized_name = ?",
                (norm,),
            ).fetchone()
            if row:
                tag_id = int(row["id"])
                if row["archived_at"] is not None:
                    conn.execute(
                        "UPDATE stylehub_tags SET name = ?, archived_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                        (display, tag_id),
                    )
            else:
                cursor = conn.execute(
                    "INSERT INTO stylehub_tags (name, normalized_name, created_by) VALUES (?, ?, ?)",
                    (display, norm, user_id),
                )
                tag_id = int(cursor.lastrowid)
            tag_ids.append(tag_id)

        conn.execute(
            f"DELETE FROM stylehub_asset_tags WHERE asset_id IN ({asset_placeholders})",
            tuple(unique_assets),
        )
        if tag_ids:
            conn.executemany(
                """INSERT INTO stylehub_asset_tags
                   (asset_id, style_number, tag_id, assigned_by)
                   VALUES (?, ?, ?, ?)""",
                [
                    (asset_id, clean_style_number, tag_id, user_id)
                    for asset_id in unique_assets
                    for tag_id in tag_ids
                ],
            )
        changed_tag_ids.update(tag_ids)
        for tag_id in changed_tag_ids:
            conn.execute(
                """UPDATE stylehub_tags
                   SET usage_count = (SELECT COUNT(*) FROM stylehub_asset_tags WHERE tag_id = ?),
                       updated_at = CURRENT_TIMESTAMP
                   WHERE id = ?""",
                (tag_id, tag_id),
            )

    if len(unique_assets) == 1:
        return get_asset_tags(unique_assets[0])
    return {"assetIds": unique_assets, "tags": search_tags("", max(len(tag_ids), 1))}


def archive_tag(tag_id: int) -> None:
    init_stylehub_tags_schema()
    with get_db() as conn:
        row = conn.execute("SELECT id FROM stylehub_tags WHERE id = ? AND archived_at IS NULL", (tag_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Tag not found")
        conn.execute(
            "UPDATE stylehub_tags SET archived_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (tag_id,),
        )
        conn.execute("DELETE FROM stylehub_asset_tags WHERE tag_id = ?", (tag_id,))
        conn.execute("UPDATE stylehub_tags SET usage_count = 0 WHERE id = ?", (tag_id,))

