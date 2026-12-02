from __future__ import annotations

import re
import sqlite3
from pathlib import Path
from typing import Any


PENDING_TOOL = "pending"
PROJECT_ROOT = Path(__file__).resolve().parents[2]


def section_label_from_key(key: str) -> str:
    label = re.sub(r"_json$", "", key or "")
    return " ".join(part.capitalize() for part in label.split("_") if part)


def _display_path(path: str | Path) -> str:
    resolved = Path(path).resolve()
    try:
        return resolved.relative_to(PROJECT_ROOT).as_posix()
    except ValueError:
        return resolved.name


def _db_path(conn: sqlite3.Connection) -> str:
    row = conn.execute("PRAGMA database_list").fetchone()
    if not row:
        return "database"
    value = row["file"] if hasattr(row, "keys") and "file" in row.keys() else row[2]
    return _display_path(value or "database")


def _sql_tables(sql: str) -> list[str]:
    tables: list[str] = []
    for match in re.finditer(r"\b(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_][A-Za-z0-9_]*)", sql or "", flags=re.IGNORECASE):
        table = match.group(1)
        if table.lower().startswith("sqlite_"):
            continue
        if table not in tables:
            tables.append(table)
    return tables


class SourceTracker:
    def __init__(self) -> None:
        self._items: list[dict[str, str]] = []
        self._seen: set[tuple[str, str, str]] = set()

    def add_db_table(self, section_key: str, conn: sqlite3.Connection, table: str) -> None:
        clean_table = str(table or "").strip()
        if not section_key or not clean_table:
            return
        self.add(section=section_label_from_key(section_key), section_key=section_key, source=f"{_db_path(conn)}:{clean_table}")

    def add_db_query(self, section_key: str, conn: sqlite3.Connection, sql: str) -> None:
        for table in _sql_tables(sql):
            self.add_db_table(section_key, conn, table)

    def add_file(self, section_key: str, path: str | Path) -> None:
        if not section_key:
            return
        self.add(section=section_label_from_key(section_key), section_key=section_key, source=_display_path(path))

    def add(self, *, section: str, section_key: str, source: str, tool: str = PENDING_TOOL) -> None:
        clean = {
            "section": str(section or "").strip(),
            "section_key": str(section_key or "").strip(),
            "tool": str(tool or "").strip(),
            "source": str(source or "").strip(),
        }
        if not clean["section"] or not clean["source"]:
            return
        identity = (clean["section_key"], clean["tool"], clean["source"])
        if identity in self._seen:
            return
        self._seen.add(identity)
        self._items.append(clean)

    def provenance(self, section_keys: set[str] | None = None) -> list[dict[str, str]]:
        rows: list[dict[str, str]] = []
        for item in self._items:
            if section_keys is not None and item.get("section_key") not in section_keys:
                continue
            rows.append({
                "section": item["section"],
                "tool": item["tool"],
                "source": item["source"],
            })
        return rows


def sections_from_provenance(provenance: list[dict[str, str]]) -> list[str]:
    sections: list[str] = []
    for item in provenance:
        section = str(item.get("section") or "").strip()
        if section and section not in sections:
            sections.append(section)
    return sections


def tool_label_from_viktor_meta(meta: dict[str, Any]) -> str:
    endpoint = str(meta.get("endpoint") or "").strip()
    if endpoint:
        return f"Viktor {endpoint}"
    return "Viktor"


def with_tool_label(provenance: list[dict[str, str]], tool: str) -> list[dict[str, str]]:
    return [{**item, "tool": tool} for item in provenance]
