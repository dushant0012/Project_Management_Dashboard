from __future__ import annotations

import re
from typing import Iterable

from fastapi import HTTPException

from config import settings
from database import get_db

MAX_TAGS_PER_IMAGE = 100
MAX_TAG_NAME_LENGTH = 100
MAX_BULK_IMAGES = 250


def normalize_tag_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).lower()


def clean_tag_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip())


def normalize_connection_key(connection_key: str | None) -> str:
    return (connection_key or "").strip()


def _related_connection_keys(conn, connection_key: str) -> list[str]:
    if not connection_key:
        return [""]
    row = conn.execute(
        "SELECT folder_id FROM drive_connections WHERE connection_key = ?",
        (connection_key,),
    ).fetchone()
    if not row:
        return [connection_key]
    rows = conn.execute(
        """
        SELECT connection_key
        FROM drive_connections
        WHERE folder_id = ?
        ORDER BY CASE WHEN connection_key = ? THEN 0 ELSE 1 END, id DESC
        """,
        (row["folder_id"], connection_key),
    ).fetchall()
    keys = [r["connection_key"] for r in rows]
    return keys or [connection_key]


def _log_tag_lookup(action: str, file_id: str | None, requested_key: str, keys: list[str], count: int) -> None:
    print(
        "[DRIVE TAGS]",
        action,
        f"db={settings.DB_PATH}",
        f"requested_drive_file_id={file_id or ''}",
        f"requested_connection_key={requested_key}",
        f"lookup_connection_keys={keys}",
        f"result_count={count}",
    )


def validate_tag_names(tags: Iterable[str]) -> list[str]:
    unique: dict[str, str] = {}
    for raw in tags:
        clean = clean_tag_name(raw)
        norm = normalize_tag_name(clean)
        if not norm:
            continue
        if "," in clean and not clean.replace(",", "").strip():
            continue
        if len(clean) > MAX_TAG_NAME_LENGTH:
            raise HTTPException(status_code=400, detail=f"Tag names cannot exceed {MAX_TAG_NAME_LENGTH} characters")
        if norm not in unique:
            unique[norm] = clean
    if len(unique) > MAX_TAGS_PER_IMAGE:
        raise HTTPException(status_code=400, detail=f"Images can have at most {MAX_TAGS_PER_IMAGE} tags")
    return list(unique.values())


def get_image_tags(file_id: str, connection_key: str | None):
    scoped_key = normalize_connection_key(connection_key)
    with get_db() as conn:
        lookup_keys = _related_connection_keys(conn, scoped_key)
        placeholders = ",".join("?" for _ in lookup_keys)
        rows = conn.execute(
            f"""
            SELECT DISTINCT t.id, t.name, t.usage_count
            FROM image_tags it
            JOIN tags t ON t.id = it.tag_id
            WHERE it.drive_file_id = ? AND it.connection_key IN ({placeholders})
            ORDER BY lower(t.name) ASC
            """,
            (file_id, *lookup_keys),
        ).fetchall()
        stored_rows = conn.execute(
            "SELECT connection_key, COUNT(*) AS count FROM image_tags WHERE drive_file_id = ? GROUP BY connection_key",
            (file_id,),
        ).fetchall()
    _log_tag_lookup("get_image_tags", file_id, scoped_key, lookup_keys, len(rows))
    if stored_rows:
        print(
            "[DRIVE TAGS]",
            "stored_mappings",
            f"drive_file_id={file_id}",
            f"stored_connection_keys={[dict(r) for r in stored_rows]}",
        )
    return [{"id": int(r["id"]), "name": r["name"], "usageCount": int(r["usage_count"] or 0)} for r in rows]


def search_tags(query: str = "", limit: int = 25):
    norm = normalize_tag_name(query)
    exact = norm
    prefix = f"{norm}%"
    contains = f"%{norm}%"
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, name, usage_count
            FROM tags
            WHERE ? = '' OR normalized_name LIKE ?
            ORDER BY
                CASE
                    WHEN normalized_name = ? THEN 0
                    WHEN normalized_name LIKE ? THEN 1
                    ELSE 2
                END,
                usage_count DESC,
                lower(name) ASC
            LIMIT ?
            """,
            (norm, contains, exact, prefix, limit),
        ).fetchall()
    return [{"id": int(r["id"]), "name": r["name"], "usageCount": int(r["usage_count"] or 0)} for r in rows]


def search_tagged_file_ids(query: str, connection_key: str | None, limit: int = 100) -> list[str]:
    norm = normalize_tag_name(query)
    if not norm:
        return []
    scoped_key = normalize_connection_key(connection_key)
    with get_db() as conn:
        lookup_keys = _related_connection_keys(conn, scoped_key)
        placeholders = ",".join("?" for _ in lookup_keys)
        rows = conn.execute(
            f"""
            SELECT DISTINCT it.drive_file_id
            FROM image_tags it
            JOIN tags t ON t.id = it.tag_id
            WHERE it.connection_key IN ({placeholders})
              AND t.normalized_name LIKE ?
            LIMIT ?
            """,
            (*lookup_keys, f"%{norm}%", limit),
        ).fetchall()
    _log_tag_lookup("search_tagged_file_ids", None, scoped_key, lookup_keys, len(rows))
    return [r["drive_file_id"] for r in rows]


def replace_tags_for_images(file_ids: list[str], tag_names: list[str], connection_key: str | None, user_id: int):
    clean_file_ids = []
    seen_file_ids = set()
    for file_id in file_ids:
        clean_id = (file_id or "").strip()
        if clean_id and clean_id not in seen_file_ids:
            seen_file_ids.add(clean_id)
            clean_file_ids.append(clean_id)
    if not clean_file_ids:
        raise HTTPException(status_code=400, detail="At least one image file id is required")
    if len(clean_file_ids) > MAX_BULK_IMAGES:
        raise HTTPException(status_code=400, detail=f"Cannot update more than {MAX_BULK_IMAGES} images at once")

    clean_names = validate_tag_names(tag_names)
    scoped_key = normalize_connection_key(connection_key)
    normalized = {normalize_tag_name(name): name for name in clean_names}

    with get_db() as conn:
        print(
            "[DRIVE TAGS]",
            "replace_tags_for_images",
            f"db={settings.DB_PATH}",
            f"stored_drive_file_ids={clean_file_ids}",
            f"stored_connection_key={scoped_key}",
        )
        old_tag_ids = set()
        if clean_file_ids:
            placeholders = ",".join("?" for _ in clean_file_ids)
            rows = conn.execute(
                f"SELECT DISTINCT tag_id FROM image_tags WHERE connection_key = ? AND drive_file_id IN ({placeholders})",
                (scoped_key, *clean_file_ids),
            ).fetchall()
            old_tag_ids = {int(r["tag_id"]) for r in rows}

        tag_ids: list[int] = []
        if normalized:
            norms = list(normalized.keys())
            placeholders = ",".join("?" for _ in norms)
            existing_rows = conn.execute(
                f"SELECT id, normalized_name FROM tags WHERE normalized_name IN ({placeholders})",
                tuple(norms),
            ).fetchall()
            existing = {r["normalized_name"]: int(r["id"]) for r in existing_rows}

            missing = [(display, norm, user_id) for norm, display in normalized.items() if norm not in existing]
            if missing:
                conn.executemany(
                    "INSERT INTO tags (name, normalized_name, created_by) VALUES (?, ?, ?)",
                    missing,
                )
                new_rows = conn.execute(
                    f"SELECT id, normalized_name FROM tags WHERE normalized_name IN ({placeholders})",
                    tuple(norms),
                ).fetchall()
                existing = {r["normalized_name"]: int(r["id"]) for r in new_rows}
            tag_ids = [existing[norm] for norm in norms]

        placeholders = ",".join("?" for _ in clean_file_ids)
        conn.execute(
            f"DELETE FROM image_tags WHERE connection_key = ? AND drive_file_id IN ({placeholders})",
            (scoped_key, *clean_file_ids),
        )

        if tag_ids:
            rows = [
                (file_id, scoped_key, tag_id, user_id)
                for file_id in clean_file_ids
                for tag_id in tag_ids
            ]
            conn.executemany(
                """
                INSERT OR IGNORE INTO image_tags
                    (drive_file_id, connection_key, tag_id, created_by)
                VALUES (?, ?, ?, ?)
                """,
                rows,
            )

        changed_tag_ids = old_tag_ids.union(tag_ids)
        for tag_id in changed_tag_ids:
            conn.execute(
                "UPDATE tags SET usage_count = (SELECT COUNT(*) FROM image_tags WHERE tag_id = ?) WHERE id = ?",
                (tag_id, tag_id),
            )

    if len(clean_file_ids) == 1:
        return get_image_tags(clean_file_ids[0], scoped_key)
    return {"fileIds": clean_file_ids, "tags": search_tags("", limit=len(tag_ids) or 1)}


def cleanup_image_tags(file_id: str, connection_key: str | None):
    scoped_key = normalize_connection_key(connection_key)
    with get_db() as conn:
        print(
            "[DRIVE TAGS]",
            "cleanup_image_tags",
            f"db={settings.DB_PATH}",
            f"stored_drive_file_id={file_id}",
            f"stored_connection_key={scoped_key}",
        )
        rows = conn.execute(
            "SELECT DISTINCT tag_id FROM image_tags WHERE drive_file_id = ? AND connection_key = ?",
            (file_id, scoped_key),
        ).fetchall()
        tag_ids = [int(r["tag_id"]) for r in rows]
        conn.execute(
            "DELETE FROM image_tags WHERE drive_file_id = ? AND connection_key = ?",
            (file_id, scoped_key),
        )
        for tag_id in tag_ids:
            conn.execute(
                "UPDATE tags SET usage_count = (SELECT COUNT(*) FROM image_tags WHERE tag_id = ?) WHERE id = ?",
                (tag_id, tag_id),
            )


def copy_image_tags(source_file_id: str, target_file_id: str, connection_key: str | None, user_id: int):
    source_id = (source_file_id or "").strip()
    target_id = (target_file_id or "").strip()
    if not source_id or not target_id or source_id == target_id:
        return get_image_tags(target_id, connection_key) if target_id else []

    scoped_key = normalize_connection_key(connection_key)
    with get_db() as conn:
        print(
            "[DRIVE TAGS]",
            "copy_image_tags",
            f"db={settings.DB_PATH}",
            f"source_drive_file_id={source_id}",
            f"target_drive_file_id={target_id}",
            f"stored_connection_key={scoped_key}",
        )
        rows = conn.execute(
            """
            SELECT tag_id
            FROM image_tags
            WHERE drive_file_id = ? AND connection_key = ?
            """,
            (source_id, scoped_key),
        ).fetchall()
        tag_ids = [int(r["tag_id"]) for r in rows]
        if tag_ids:
            conn.executemany(
                """
                INSERT OR IGNORE INTO image_tags
                    (drive_file_id, connection_key, tag_id, created_by)
                VALUES (?, ?, ?, ?)
                """,
                [(target_id, scoped_key, tag_id, user_id) for tag_id in tag_ids],
            )
            for tag_id in tag_ids:
                conn.execute(
                    "UPDATE tags SET usage_count = (SELECT COUNT(*) FROM image_tags WHERE tag_id = ?) WHERE id = ?",
                    (tag_id, tag_id),
                )
    return get_image_tags(target_id, scoped_key)
