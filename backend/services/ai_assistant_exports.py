from __future__ import annotations

import io
import json
import re
import os
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from services.ai_assistant_memory import list_memories
from services.ai_assistant_sessions import compact_text, json_loads, list_conversation_context_summaries


EXPORT_DIR = Path(__file__).resolve().parents[1] / "exports" / "ai-assistant"


def ensure_ai_assistant_export_schema(conn) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS ai_assistant_export_jobs (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id      INTEGER NOT NULL,
            job_type     TEXT NOT NULL,
            status       TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
            format       TEXT NOT NULL,
            file_path    TEXT,
            error        TEXT,
            created_at   TEXT DEFAULT (datetime('now')),
            completed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ai_assistant_export_jobs_user_created
            ON ai_assistant_export_jobs(user_id, created_at DESC);
        """
    )


def export_filename(label: str, extension: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (label or "").lower()).strip("-")
    slug = slug[:70] or "ai-assistant-export"
    return f"{slug}-{datetime.now(timezone.utc).date().isoformat()}.{extension.lstrip('.')}"


def get_owned_export_job(conn, user_id: int, job_id: int) -> dict[str, Any] | None:
    row = conn.execute(
        """
        SELECT *
        FROM ai_assistant_export_jobs
        WHERE id = ? AND user_id = ?
        """,
        (job_id, user_id),
    ).fetchone()
    return dict(row) if row else None


def build_conversations_export(conn, user_id: int, conversation_id: int | None = None) -> dict[str, Any]:
    conversations = _conversation_rows(conn, user_id, conversation_id)
    if conversation_id is not None and not conversations:
        raise ValueError("Conversation not found.")
    return {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "user_id": user_id,
        "conversations": [
            {
                **conversation,
                "context_conversations": list_conversation_context_summaries(conn, user_id, int(conversation["id"])),
                "messages": _message_rows(conn, int(conversation["id"])),
            }
            for conversation in conversations
        ],
    }


def build_conversations_text(conn, user_id: int, conversation_id: int | None = None) -> str:
    payload = build_conversations_export(conn, user_id, conversation_id)
    lines = [
        "AI Assistant Conversations",
        f"Exported: {payload['exported_at']}",
        "",
    ]
    for conversation in payload["conversations"]:
        lines.extend([
            f"# {conversation.get('title') or 'New conversation'}",
            f"Conversation ID: {conversation.get('id')}",
            f"Updated: {conversation.get('updated_at') or conversation.get('created_at') or ''}",
            "",
        ])
        for message in conversation.get("messages") or []:
            role = str(message.get("role") or "").upper()
            content = str(message.get("content") or "")
            lines.extend([f"{role}:", content, ""])
        lines.append("")
    return "\n".join(lines).strip() + "\n"


def build_memories_export(conn, user_id: int) -> dict[str, Any]:
    return {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "user_id": user_id,
        "memories": list_memories(conn, user_id, limit=10000),
    }


def create_account_archive_job(conn, user_id: int) -> dict[str, Any]:
    cur = conn.execute(
        """
        INSERT INTO ai_assistant_export_jobs (user_id, job_type, status, format)
        VALUES (?, 'account_archive', 'running', 'zip')
        """,
        (user_id,),
    )
    job_id = int(cur.lastrowid)
    try:
        EXPORT_DIR.mkdir(parents=True, exist_ok=True)
        path = EXPORT_DIR / export_filename(f"ai-assistant-account-archive-{user_id}-{job_id}", "zip")
        conversations = build_conversations_export(conn, user_id)
        memories = build_memories_export(conn, user_id)
        with zipfile.ZipFile(path, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("conversations.json", json.dumps(conversations, ensure_ascii=False, default=str, indent=2))
            archive.writestr("memories.json", json.dumps(memories, ensure_ascii=False, default=str, indent=2))
        conn.execute(
            """
            UPDATE ai_assistant_export_jobs
            SET status = 'completed', file_path = ?, completed_at = datetime('now')
            WHERE id = ? AND user_id = ?
            """,
            (str(path), job_id, user_id),
        )
    except Exception as exc:
        conn.execute(
            """
            UPDATE ai_assistant_export_jobs
            SET status = 'failed', error = ?, completed_at = datetime('now')
            WHERE id = ? AND user_id = ?
            """,
            (compact_text(str(exc), 700), job_id, user_id),
        )
    return get_owned_export_job(conn, user_id, job_id) or {"id": job_id, "status": "failed"}


def remove_legacy_archive_text(path: str | Path) -> None:
    archive_path = Path(path)
    if not archive_path.exists() or archive_path.suffix.lower() != ".zip":
        return

    with zipfile.ZipFile(archive_path, mode="r") as archive:
        entries = archive.infolist()
        if not any(entry.filename == "conversations.txt" for entry in entries):
            return
        kept_entries = [
            (entry, archive.read(entry.filename))
            for entry in entries
            if entry.filename != "conversations.txt"
        ]

    temp_path = archive_path.with_suffix(f"{archive_path.suffix}.tmp")
    with zipfile.ZipFile(temp_path, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for entry, content in kept_entries:
            archive.writestr(entry, content)
    os.replace(temp_path, archive_path)


def json_bytes(payload: Any) -> bytes:
    return json.dumps(payload, ensure_ascii=False, default=str, indent=2).encode("utf-8")


def text_bytes(text: str) -> bytes:
    return text.encode("utf-8")


def _conversation_rows(conn, user_id: int, conversation_id: int | None = None) -> list[dict[str, Any]]:
    sql = """
        SELECT id, user_id, title, summary, last_user_message, is_archived, created_at, updated_at
        FROM ai_assistant_conversations
        WHERE user_id = ? AND is_archived = 0
    """
    params: list[Any] = [user_id]
    if conversation_id is not None:
        sql += " AND id = ?"
        params.append(conversation_id)
    sql += " ORDER BY updated_at DESC, id DESC"
    return [dict(row) for row in conn.execute(sql, tuple(params)).fetchall()]


def _message_rows(conn, conversation_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT id, conversation_id, role, content, sources_json, metadata_json, created_at
        FROM ai_assistant_messages
        WHERE conversation_id = ?
        ORDER BY id ASC
        """,
        (conversation_id,),
    ).fetchall()
    messages: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item["sources"] = json_loads(item.pop("sources_json", None), [])
        item["metadata"] = json_loads(item.pop("metadata_json", None), {})
        messages.append(item)
    return messages


def stream_bytes(content: bytes) -> io.BytesIO:
    return io.BytesIO(content)
