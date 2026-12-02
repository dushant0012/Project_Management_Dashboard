from __future__ import annotations

import json
import re
from typing import Any


DEFAULT_CONVERSATION_TITLE = "New conversation"


def ensure_ai_assistant_session_schema(conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS ai_assistant_conversations (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id         INTEGER NOT NULL,
            title           TEXT NOT NULL DEFAULT 'New conversation',
            summary         TEXT,
            last_user_message TEXT,
            is_archived     INTEGER NOT NULL DEFAULT 0,
            created_at      TEXT DEFAULT (datetime('now')),
            updated_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_ai_assistant_conversations_user_updated
            ON ai_assistant_conversations(user_id, is_archived, updated_at DESC);

        CREATE TABLE IF NOT EXISTS ai_assistant_messages (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            conversation_id INTEGER NOT NULL REFERENCES ai_assistant_conversations(id) ON DELETE CASCADE,
            role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
            content         TEXT NOT NULL,
            sources_json    TEXT,
            metadata_json   TEXT,
            created_at      TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_ai_assistant_messages_conversation_created
            ON ai_assistant_messages(conversation_id, created_at, id);

        CREATE TABLE IF NOT EXISTS ai_assistant_conversation_context_links (
            conversation_id        INTEGER NOT NULL REFERENCES ai_assistant_conversations(id) ON DELETE CASCADE,
            source_conversation_id INTEGER NOT NULL REFERENCES ai_assistant_conversations(id) ON DELETE CASCADE,
            created_at             TEXT DEFAULT (datetime('now')),
            PRIMARY KEY (conversation_id, source_conversation_id)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_assistant_context_links_source
            ON ai_assistant_conversation_context_links(source_conversation_id);
        """
    )
    _add_column(conn, "ai_assistant_conversations", "summary", "TEXT")
    _add_column(conn, "ai_assistant_conversations", "last_user_message", "TEXT")


def _add_column(conn, table: str, column: str, column_type: str) -> None:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {column_type}")


def compact_text(value: str, limit: int = 420) -> str:
    text = re.sub(r"\s+", " ", (value or "").strip())
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 3)].rstrip() + "..."


def title_from_message(message: str) -> str:
    title = compact_text(message, 58)
    return title or DEFAULT_CONVERSATION_TITLE


def json_loads(value: Any, fallback: Any) -> Any:
    if not value:
        return fallback
    try:
        return json.loads(value)
    except Exception:
        return fallback


def conversation_out(row: Any, message_count: int | None = None) -> dict[str, Any]:
    out = dict(row)
    if message_count is not None:
        out["message_count"] = message_count
    return out


def message_out(row: Any) -> dict[str, Any]:
    out = dict(row)
    out.pop("sources_json", None)
    out["metadata"] = json_loads(out.pop("metadata_json", None), {})
    sections = out["metadata"].get("sections") if isinstance(out["metadata"], dict) else None
    out["sections"] = sections if isinstance(sections, list) else []
    provenance = out["metadata"].get("provenance") if isinstance(out["metadata"], dict) else None
    provenance_rows: list[dict[str, Any]] = []
    if isinstance(provenance, list):
        provenance_rows = [
            item for item in provenance
            if isinstance(item, dict) and item.get("section")
        ]
    out["provenance"] = provenance_rows
    tool_calls = out["metadata"].get("tool_calls") if isinstance(out["metadata"], dict) else None
    out["tool_calls"] = [item for item in tool_calls if isinstance(item, dict)] if isinstance(tool_calls, list) else []
    return out


def get_owned_conversation(conn, conversation_id: int, user_id: int, include_archived: bool = False):
    sql = "SELECT * FROM ai_assistant_conversations WHERE id = ? AND user_id = ?"
    params: tuple[Any, ...] = (conversation_id, user_id)
    if not include_archived:
        sql += " AND is_archived = 0"
    return conn.execute(sql, params).fetchone()


def create_conversation(conn, user_id: int, title: str | None = None) -> dict[str, Any]:
    cur = conn.execute(
        """
        INSERT INTO ai_assistant_conversations (user_id, title)
        VALUES (?, ?)
        """,
        (user_id, title_from_message(title or "")),
    )
    row = conn.execute(
        "SELECT * FROM ai_assistant_conversations WHERE id = ?",
        (int(cur.lastrowid),),
    ).fetchone()
    return conversation_out(row, message_count=0)


def set_conversation_context_links(
    conn,
    conversation_id: int,
    user_id: int,
    source_conversation_ids: list[int] | None,
) -> None:
    conversation = get_owned_conversation(conn, conversation_id, user_id)
    if not conversation:
        raise ValueError("Conversation not found.")

    clean_ids: list[int] = []
    seen: set[int] = set()
    for raw_id in source_conversation_ids or []:
        try:
            source_id = int(raw_id)
        except (TypeError, ValueError):
            continue
        if source_id == conversation_id or source_id in seen:
            continue
        seen.add(source_id)
        clean_ids.append(source_id)

    conn.execute(
        "DELETE FROM ai_assistant_conversation_context_links WHERE conversation_id = ?",
        (conversation_id,),
    )
    if not clean_ids:
        return

    rows = conn.execute(
        f"""
        SELECT id
        FROM ai_assistant_conversations
        WHERE user_id = ?
          AND is_archived = 0
          AND id IN ({",".join("?" for _ in clean_ids)})
        """,
        (user_id, *clean_ids),
    ).fetchall()
    owned_ids = {int(row["id"]) for row in rows}
    conn.executemany(
        """
        INSERT OR IGNORE INTO ai_assistant_conversation_context_links
            (conversation_id, source_conversation_id)
        VALUES (?, ?)
        """,
        [(conversation_id, source_id) for source_id in clean_ids if source_id in owned_ids],
    )


def list_conversation_context_summaries(conn, user_id: int, conversation_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.id, c.title, c.summary, c.last_user_message, c.updated_at
        FROM ai_assistant_conversation_context_links l
        JOIN ai_assistant_conversations c ON c.id = l.source_conversation_id
        WHERE l.conversation_id = ?
          AND c.user_id = ?
          AND c.is_archived = 0
          AND (c.summary IS NOT NULL OR c.last_user_message IS NOT NULL)
        ORDER BY c.updated_at DESC, c.id DESC
        LIMIT 8
        """,
        (conversation_id, user_id),
    ).fetchall()
    return [dict(row) for row in rows]


def append_message(
    conn,
    conversation_id: int,
    role: str,
    content: str,
    *,
    sources: list[str] | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cur = conn.execute(
        """
        INSERT INTO ai_assistant_messages
            (conversation_id, role, content, sources_json, metadata_json)
        VALUES (?, ?, ?, ?, ?)
        """,
        (
            conversation_id,
            role,
            content,
            json.dumps(sources or [], default=str),
            json.dumps(metadata or {}, default=str),
        ),
    )
    row = conn.execute(
        "SELECT * FROM ai_assistant_messages WHERE id = ?",
        (int(cur.lastrowid),),
    ).fetchone()
    return message_out(row)


def recent_history(conn, conversation_id: int, limit: int = 8) -> list[dict[str, str]]:
    rows = conn.execute(
        """
        SELECT role, content
        FROM ai_assistant_messages
        WHERE conversation_id = ?
        ORDER BY id DESC
        LIMIT ?
        """,
        (conversation_id, limit),
    ).fetchall()
    history = [{"role": r["role"], "content": r["content"]} for r in reversed(rows)]
    return [h for h in history if h["role"] in {"user", "assistant"} and h["content"]]


def recent_history_before_message(conn, conversation_id: int, message_id: int, limit: int = 8) -> list[dict[str, str]]:
    rows = conn.execute(
        """
        SELECT role, content
        FROM ai_assistant_messages
        WHERE conversation_id = ? AND id < ?
        ORDER BY id DESC
        LIMIT ?
        """,
        (conversation_id, message_id, limit),
    ).fetchall()
    history = [{"role": r["role"], "content": r["content"]} for r in reversed(rows)]
    return [h for h in history if h["role"] in {"user", "assistant"} and h["content"]]


def touch_conversation(conn, conversation_id: int, *, title: str | None = None) -> None:
    if title:
        conn.execute(
            "UPDATE ai_assistant_conversations SET title = ?, updated_at = datetime('now') WHERE id = ?",
            (title, conversation_id),
        )
    else:
        conn.execute(
            "UPDATE ai_assistant_conversations SET updated_at = datetime('now') WHERE id = ?",
            (conversation_id,),
        )


def rename_conversation(conn, conversation_id: int, user_id: int, title: str) -> dict[str, Any]:
    clean_title = compact_text(title, 90)
    if not clean_title:
        raise ValueError("Conversation title is required.")
    row = get_owned_conversation(conn, conversation_id, user_id)
    if not row:
        raise ValueError("Conversation not found.")
    conn.execute(
        """
        UPDATE ai_assistant_conversations
        SET title = ?, updated_at = datetime('now')
        WHERE id = ? AND user_id = ?
        """,
        (clean_title, conversation_id, user_id),
    )
    updated = get_owned_conversation(conn, conversation_id, user_id)
    return conversation_out(updated, message_count=count_messages(conn, conversation_id))


def update_conversation_summary(conn, user_id: int, conversation_id: int, summary: str, last_user_message: str) -> None:
    conn.execute(
        """
        UPDATE ai_assistant_conversations
        SET summary = ?, last_user_message = ?, updated_at = datetime('now')
        WHERE id = ? AND user_id = ?
        """,
        (compact_text(summary, 700), compact_text(last_user_message, 260), conversation_id, user_id),
    )


def list_conversations(conn, user_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.*, COUNT(m.id) AS message_count
        FROM ai_assistant_conversations c
        JOIN ai_assistant_messages m ON m.conversation_id = c.id
        WHERE c.user_id = ? AND c.is_archived = 0
        GROUP BY c.id
        HAVING SUM(CASE WHEN m.role = 'user' THEN 1 ELSE 0 END) > 0
        ORDER BY c.updated_at DESC, c.id DESC
        LIMIT 100
        """,
        (user_id,),
    ).fetchall()
    return [conversation_out(row) for row in rows]


def get_conversation_messages(conn, conversation_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT *
        FROM ai_assistant_messages
        WHERE conversation_id = ?
        ORDER BY id ASC
        """,
        (conversation_id,),
    ).fetchall()
    return [message_out(row) for row in rows]


def get_conversation_message(conn, conversation_id: int, user_id: int, message_id: int) -> dict[str, Any]:
    conversation = get_owned_conversation(conn, conversation_id, user_id)
    if not conversation:
        raise ValueError("Conversation not found.")
    row = conn.execute(
        """
        SELECT *
        FROM ai_assistant_messages
        WHERE id = ? AND conversation_id = ?
        """,
        (message_id, conversation_id),
    ).fetchone()
    if not row:
        raise ValueError("Message not found.")
    return message_out(row)


def update_message_content(conn, conversation_id: int, user_id: int, message_id: int, content: str) -> dict[str, Any]:
    clean_content = content.strip()
    if not clean_content:
        raise ValueError("Message content is required.")
    conversation = get_owned_conversation(conn, conversation_id, user_id)
    if not conversation:
        raise ValueError("Conversation not found.")
    row = conn.execute(
        """
        SELECT *
        FROM ai_assistant_messages
        WHERE id = ? AND conversation_id = ?
        """,
        (message_id, conversation_id),
    ).fetchone()
    if not row:
        raise ValueError("Message not found.")
    conn.execute(
        """
        UPDATE ai_assistant_messages
        SET content = ?
        WHERE id = ? AND conversation_id = ?
        """,
        (clean_content, message_id, conversation_id),
    )
    if row["role"] == "user":
        first_user_id = conn.execute(
            """
            SELECT id
            FROM ai_assistant_messages
            WHERE conversation_id = ? AND role = 'user'
            ORDER BY id ASC
            LIMIT 1
            """,
            (conversation_id,),
        ).fetchone()
        if first_user_id and int(first_user_id["id"]) == message_id:
            touch_conversation(conn, conversation_id, title=title_from_message(clean_content))
        else:
            touch_conversation(conn, conversation_id)
    else:
        touch_conversation(conn, conversation_id)
    _refresh_conversation_rollup(conn, user_id, conversation_id)
    updated = conn.execute(
        "SELECT * FROM ai_assistant_messages WHERE id = ? AND conversation_id = ?",
        (message_id, conversation_id),
    ).fetchone()
    return message_out(updated)


def delete_messages_after(conn, conversation_id: int, message_id: int) -> None:
    conn.execute(
        """
        DELETE FROM ai_assistant_messages
        WHERE conversation_id = ? AND id > ?
        """,
        (conversation_id, message_id),
    )


def revert_conversation_to_message(conn, conversation_id: int, user_id: int, message_id: int) -> dict[str, Any]:
    conversation = get_owned_conversation(conn, conversation_id, user_id)
    if not conversation:
        raise ValueError("Conversation not found.")
    row = conn.execute(
        """
        SELECT id
        FROM ai_assistant_messages
        WHERE id = ? AND conversation_id = ?
        """,
        (message_id, conversation_id),
    ).fetchone()
    if not row:
        raise ValueError("Message not found.")
    delete_messages_after(conn, conversation_id, message_id)
    touch_conversation(conn, conversation_id)
    _refresh_conversation_rollup(conn, user_id, conversation_id)
    updated = get_owned_conversation(conn, conversation_id, user_id)
    return conversation_out(updated, message_count=count_messages(conn, conversation_id))


def count_messages(conn, conversation_id: int) -> int:
    return int(conn.execute(
        "SELECT COUNT(*) FROM ai_assistant_messages WHERE conversation_id = ?",
        (conversation_id,),
    ).fetchone()[0])


def count_user_messages(conn, conversation_id: int) -> int:
    return int(conn.execute(
        """
        SELECT COUNT(*)
        FROM ai_assistant_messages
        WHERE conversation_id = ? AND role = 'user'
        """,
        (conversation_id,),
    ).fetchone()[0])


def _refresh_conversation_rollup(conn, user_id: int, conversation_id: int) -> None:
    last_user = conn.execute(
        """
        SELECT content
        FROM ai_assistant_messages
        WHERE conversation_id = ? AND role = 'user'
        ORDER BY id DESC
        LIMIT 1
        """,
        (conversation_id,),
    ).fetchone()
    last_assistant = conn.execute(
        """
        SELECT content
        FROM ai_assistant_messages
        WHERE conversation_id = ? AND role = 'assistant'
        ORDER BY id DESC
        LIMIT 1
        """,
        (conversation_id,),
    ).fetchone()
    last_user_message = str(last_user["content"] or "") if last_user else ""
    summary_parts = [f"Last user request: {compact_text(last_user_message, 180)}"] if last_user_message else []
    if last_assistant:
        summary_parts.append(f"Last assistant answer: {compact_text(str(last_assistant['content'] or ''), 220)}")
    conn.execute(
        """
        UPDATE ai_assistant_conversations
        SET summary = ?, last_user_message = ?, updated_at = datetime('now')
        WHERE id = ? AND user_id = ?
        """,
        (compact_text(" | ".join(summary_parts), 700), compact_text(last_user_message, 260), conversation_id, user_id),
    )


def archive_conversation(conn, conversation_id: int) -> None:
    conn.execute(
        """
        UPDATE ai_assistant_conversations
        SET is_archived = 1, updated_at = datetime('now')
        WHERE id = ?
        """,
        (conversation_id,),
    )
