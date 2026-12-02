from __future__ import annotations

import re
from typing import Any

from services.ai_assistant_sessions import (
    compact_text,
    list_conversation_context_summaries,
    get_owned_conversation,
    update_conversation_summary,
)


def ensure_ai_assistant_memory_schema(conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS ai_assistant_memories (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id         INTEGER NOT NULL,
            memory_key      TEXT NOT NULL,
            memory_type     TEXT NOT NULL,
            content         TEXT NOT NULL,
            source_conversation_id INTEGER REFERENCES ai_assistant_conversations(id) ON DELETE SET NULL,
            source_message_id INTEGER REFERENCES ai_assistant_messages(id) ON DELETE SET NULL,
            weight          INTEGER NOT NULL DEFAULT 1,
            is_archived     INTEGER NOT NULL DEFAULT 0,
            created_at      TEXT DEFAULT (datetime('now')),
            updated_at      TEXT DEFAULT (datetime('now')),
            UNIQUE(user_id, memory_key)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_assistant_memories_user_updated
            ON ai_assistant_memories(user_id, is_archived, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ai_assistant_memories_user_type
            ON ai_assistant_memories(user_id, memory_type, updated_at DESC);
        """
    )
    _add_column(conn, "ai_assistant_memories", "source_message_id", "INTEGER REFERENCES ai_assistant_messages(id) ON DELETE SET NULL")


def refresh_memory_after_reply(
    conn,
    *,
    user_id: int,
    conversation_id: int,
    user_message: str,
    assistant_answer: str,
    sources: list[str] | None = None,
    action: Any = None,
    source_message_id: int | None = None,
) -> None:
    conversation = get_owned_conversation(conn, conversation_id, user_id)
    if not conversation:
        return

    title = str(conversation["title"] or "")
    summary = _session_summary(title, user_message, assistant_answer)
    update_conversation_summary(conn, user_id, conversation_id, summary, user_message)

    for memory in _derive_memories(user_message, assistant_answer, sources or [], action):
        _upsert_memory(
            conn,
            user_id=user_id,
            conversation_id=conversation_id,
            source_message_id=source_message_id,
            memory_type=memory["type"],
            memory_key=_memory_key(memory["type"], memory["key"]),
            content=memory["content"],
        )


def build_memory_context(conn, user_id: int, conversation_id: int | None, question: str) -> dict[str, Any]:
    current = None
    if conversation_id is not None:
        row = get_owned_conversation(conn, conversation_id, user_id)
        if row:
            current = {
                "id": row["id"],
                "title": row["title"],
                "summary": row["summary"],
                "last_user_message": row["last_user_message"],
                "updated_at": row["updated_at"],
            }

    selected_rows = list_conversation_context_summaries(conn, user_id, conversation_id) if conversation_id is not None else []

    entities = _extract_query_entities(question)
    if entities:
        clauses = []
        params: list[Any] = [user_id]
        for entity in entities:
            clauses.append("(LOWER(content) LIKE ? OR LOWER(memory_key) LIKE ?)")
            like = f"%{entity.lower()}%"
            params.extend([like, like])
        memory_rows = conn.execute(
            f"""
            SELECT memory_type, content, source_conversation_id, weight, updated_at
            FROM ai_assistant_memories
            WHERE user_id = ? AND is_archived = 0 AND ({' OR '.join(clauses)})
            ORDER BY weight DESC, updated_at DESC
            LIMIT 8
            """,
            tuple(params),
        ).fetchall()
    else:
        memory_rows = conn.execute(
            """
            SELECT memory_type, content, source_conversation_id, weight, updated_at
            FROM ai_assistant_memories
            WHERE user_id = ? AND is_archived = 0
            ORDER BY updated_at DESC
            LIMIT 8
            """,
            (user_id,),
        ).fetchall()

    return {
        "scope": "current_logged_in_user_only",
        "current_conversation": current,
        "selected_previous_conversations": selected_rows,
        "recent_conversations": selected_rows,
        "relevant_memories": [dict(row) for row in memory_rows],
    }


def list_memories(conn, user_id: int, limit: int = 200) -> list[dict[str, Any]]:
    ensure_ai_assistant_memory_schema(conn)
    rows = conn.execute(
        """
        SELECT id, user_id, memory_key, memory_type, content, source_conversation_id,
               source_message_id, weight, created_at, updated_at
        FROM ai_assistant_memories
        WHERE user_id = ? AND is_archived = 0
        ORDER BY updated_at DESC, id DESC
        LIMIT ?
        """,
        (user_id, limit),
    ).fetchall()
    return [dict(row) for row in rows]


def update_memory(conn, user_id: int, memory_id: int, content: str) -> dict[str, Any]:
    ensure_ai_assistant_memory_schema(conn)
    clean_content = compact_text(content, 700)
    if not clean_content:
        raise ValueError("Memory content is required.")
    existing = conn.execute(
        """
        SELECT id
        FROM ai_assistant_memories
        WHERE id = ? AND user_id = ? AND is_archived = 0
        """,
        (memory_id, user_id),
    ).fetchone()
    if not existing:
        raise ValueError("Memory not found.")
    conn.execute(
        """
        UPDATE ai_assistant_memories
        SET content = ?, updated_at = datetime('now')
        WHERE id = ? AND user_id = ?
        """,
        (clean_content, memory_id, user_id),
    )
    row = conn.execute(
        """
        SELECT id, user_id, memory_key, memory_type, content, source_conversation_id,
               source_message_id, weight, created_at, updated_at
        FROM ai_assistant_memories
        WHERE id = ? AND user_id = ?
        """,
        (memory_id, user_id),
    ).fetchone()
    return dict(row)


def archive_memory(conn, user_id: int, memory_id: int) -> None:
    ensure_ai_assistant_memory_schema(conn)
    cur = conn.execute(
        """
        UPDATE ai_assistant_memories
        SET is_archived = 1, updated_at = datetime('now')
        WHERE id = ? AND user_id = ? AND is_archived = 0
        """,
        (memory_id, user_id),
    )
    if cur.rowcount == 0:
        raise ValueError("Memory not found.")


def _add_column(conn, table: str, column: str, column_type: str) -> None:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {column_type}")


def _derive_memories(
    user_message: str,
    assistant_answer: str,
    sources: list[str],
    action: Any,
) -> list[dict[str, str]]:
    memories: list[dict[str, str]] = []
    text = user_message.strip()
    if not text:
        return memories

    memories.append({
        "type": "conversation_focus",
        "key": text,
        "content": f"Recent AI Assistant focus: {compact_text(text, 260)}",
    })

    for entity in _extract_named_entities(text):
        memories.append({
            "type": entity["type"],
            "key": entity["value"],
            "content": f"User discussed {entity['label']}: {entity['value']}. Last request: {compact_text(text, 220)}",
        })

    if _looks_like_user_instruction(text):
        memories.append({
            "type": "user_instruction",
            "key": text,
            "content": f"User instruction/preference: {compact_text(text, 260)}",
        })

    if isinstance(action, dict) and action.get("type"):
        action_type = str(action.get("type"))
        memories.append({
            "type": "assistant_action",
            "key": f"{action_type}:{text}",
            "content": f"Assistant action {action_type}: {compact_text(text, 220)}",
        })

    if sources:
        source_key = "|".join(sorted(str(source) for source in sources))
        memories.append({
            "type": "source_context",
            "key": source_key,
            "content": f"Recent answer used sources: {', '.join(str(source) for source in sources[:6])}",
        })

    if assistant_answer:
        memories.append({
            "type": "last_answer",
            "key": text,
            "content": f"Last assistant answer summary: {compact_text(assistant_answer, 260)}",
        })

    return _dedupe_memories(memories)


def _extract_query_entities(text: str) -> list[str]:
    entities = [entity["value"] for entity in _extract_named_entities(text)]
    if entities:
        return entities[:8]

    quoted = re.findall(r"[\"']([^\"']{3,80})[\"']", text or "")
    if quoted:
        return [compact_text(item, 80).lower() for item in quoted[:4]]

    return []


def _extract_named_entities(text: str) -> list[dict[str, str]]:
    entities: list[dict[str, str]] = []

    for match in re.finditer(r"\bstyle\s*#?\s*([A-Za-z0-9_-]{3,40})\b", text or "", flags=re.IGNORECASE):
        value = match.group(1).upper()
        entities.append({"type": "style", "label": "style", "value": value})

    for match in re.finditer(r"\bsku\s*#?\s*([A-Za-z0-9_-]{3,50})\b", text or "", flags=re.IGNORECASE):
        value = match.group(1).upper()
        entities.append({"type": "sku", "label": "SKU", "value": value})

    for match in re.finditer(r"\b[A-Z]{0,5}\d{3,}[A-Z0-9_-]*\b", text or "", flags=re.IGNORECASE):
        value = match.group(0).upper()
        entities.append({"type": "identifier", "label": "identifier", "value": value})

    for match in re.finditer(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b", text or ""):
        value = match.group(0).lower()
        entities.append({"type": "email", "label": "email", "value": value})

    return _dedupe_entities(entities)


def _looks_like_user_instruction(text: str) -> bool:
    lowered = text.lower().strip()
    instruction_patterns = (
        r"\bi\s+(need|want|prefer|like)\b",
        r"\bmake sure\b",
        r"\bremember\b",
        r"\balways\b",
        r"\bdo not\b",
        r"\bdon't\b",
        r"\buse\s+(db|database)\b",
    )
    return any(re.search(pattern, lowered) for pattern in instruction_patterns)


def _session_summary(title: str, user_message: str, assistant_answer: str) -> str:
    parts = [
        f"Topic: {compact_text(title, 90)}",
        f"Last user request: {compact_text(user_message, 180)}",
    ]
    if assistant_answer:
        parts.append(f"Last assistant answer: {compact_text(assistant_answer, 220)}")
    return " | ".join(parts)


def _upsert_memory(
    conn,
    *,
    user_id: int,
    conversation_id: int,
    source_message_id: int | None,
    memory_type: str,
    memory_key: str,
    content: str,
) -> None:
    clean_content = compact_text(content, 700)
    if not clean_content:
        return
    conn.execute(
        """
        INSERT INTO ai_assistant_memories
            (user_id, memory_key, memory_type, content, source_conversation_id, source_message_id, weight)
        VALUES (?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(user_id, memory_key) DO UPDATE SET
            content = excluded.content,
            memory_type = excluded.memory_type,
            source_conversation_id = excluded.source_conversation_id,
            source_message_id = excluded.source_message_id,
            is_archived = 0,
            weight = ai_assistant_memories.weight + 1,
            updated_at = datetime('now')
        """,
        (user_id, memory_key, memory_type, clean_content, conversation_id, source_message_id),
    )


def _memory_key(memory_type: str, value: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "-", (value or "").lower()).strip("-")
    return f"{memory_type}:{normalized[:100]}"


def _dedupe_entities(entities: list[dict[str, str]]) -> list[dict[str, str]]:
    seen: set[tuple[str, str]] = set()
    out: list[dict[str, str]] = []
    for entity in entities:
        key = (entity["type"], entity["value"].lower())
        if key in seen:
            continue
        seen.add(key)
        out.append(entity)
    return out[:10]


def _dedupe_memories(memories: list[dict[str, str]]) -> list[dict[str, str]]:
    seen: set[tuple[str, str]] = set()
    out: list[dict[str, str]] = []
    for memory in memories:
        key = (memory["type"], memory["key"].lower())
        if key in seen:
            continue
        seen.add(key)
        out.append(memory)
    return out[:12]
