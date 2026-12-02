"""Durable storage for files dropped into the side-panel tools.

Why this exists
--------------
The panel tools (Whiteboard, Media Creation) let people drop pictures and clips
straight onto a card.  The obvious shortcut is to base64 the file into the
widget's own settings, because widget settings already persist.  That shortcut
does not survive contact with reality:

* ``usePanelLayout`` writes the WHOLE panel layout — every widget — into
  localStorage on every change, and localStorage dies at about 5 MB.  It
  swallows the quota error, so the failure is silent: nobody's panel saves any
  more and nothing on screen says why.
* The same blob is PUT to ``/api/preferences`` on every keystroke elsewhere in
  the panel, so one 8 MB photo makes every unrelated edit upload 8 MB.

So the bytes live here instead, and the widget stores only a short URL.  A hard
refresh, a different browser or a different machine all resolve that URL against
the server, which is the only way "it must not lose the images" is actually
true.

Storage choice
--------------
The bytes go into a BLOB in app.db rather than to Cloudinary.  Cloudinary is
already wired up for Meta ads media, but it needs CLOUDINARY_* env vars and
returns a *public* CDN URL — right for creative Meta must fetch, wrong for a
team's internal working notes, and unavailable on any deployment where those
vars are unset.  A local BLOB always works, needs no configuration, and is
served back behind the same auth as everything else.  If volume ever justifies
object storage, swap ``_store`` and ``read_media`` and the widgets do not change.
"""
from __future__ import annotations

import re
import sqlite3
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile

from auth import get_current_user
from database import get_db

router = APIRouter(prefix="/api/panel-media", tags=["panel-media"])

# A single picture or short clip.  Anything larger belongs in Drive with a link
# pasted into the tool, and the widget says so rather than failing at 25 MB.
MAX_UPLOAD_BYTES = 25 * 1024 * 1024

ALLOWED_MIME = re.compile(r"^(image/(png|jpe?g|webp|gif|avif|svg\+xml)|video/(mp4|webm|ogg|quicktime))$", re.I)

_ID_RE = re.compile(r"^[0-9a-f]{32}$")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS panel_media (
    id          TEXT PRIMARY KEY,
    owner_id    INTEGER NOT NULL,
    filename    TEXT NOT NULL,
    mime        TEXT NOT NULL,
    byte_size   INTEGER NOT NULL,
    width       INTEGER,
    height      INTEGER,
    data        BLOB NOT NULL,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_panel_media_owner ON panel_media(owner_id);
"""


def ensure_panel_media_schema(conn: sqlite3.Connection) -> None:
    """Idempotent, matching the migration style used elsewhere in this repo."""
    conn.executescript(_SCHEMA)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _validate_id(media_id: str) -> str:
    if not _ID_RE.match(media_id or ""):
        raise HTTPException(status_code=400, detail="Invalid media id")
    return media_id


@router.post("", status_code=201)
async def upload_panel_media(
    file: UploadFile = File(...),
    width: int | None = Form(None),
    height: int | None = Form(None),
    user: dict = Depends(get_current_user),
):
    """Store one file and hand back the URL the widget should remember."""
    mime = (file.content_type or "").strip()
    if not ALLOWED_MIME.match(mime):
        raise HTTPException(
            status_code=415,
            detail=f"{mime or 'That file type'} is not supported. Use PNG, JPG, WEBP, GIF, AVIF, MP4 or WEBM.",
        )

    payload = await file.read()
    size = len(payload)
    if size == 0:
        raise HTTPException(status_code=400, detail="That file is empty.")
    if size > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=(
                f"{round(size / 1048576, 1)} MB is over the {MAX_UPLOAD_BYTES // 1048576} MB limit. "
                "Put it in Drive and paste the link instead."
            ),
        )

    media_id = uuid.uuid4().hex
    with get_db(write=True) as conn:
        ensure_panel_media_schema(conn)
        conn.execute(
            """
            INSERT INTO panel_media (id, owner_id, filename, mime, byte_size, width, height, data, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                media_id,
                user["id"],
                (file.filename or "upload")[:255],
                mime,
                size,
                width,
                height,
                sqlite3.Binary(payload),
                _now(),
            ),
        )

    return {
        "id": media_id,
        "url": f"/api/panel-media/{media_id}",
        "filename": file.filename,
        "mime": mime,
        "byte_size": size,
        "width": width,
        "height": height,
    }


@router.get("/{media_id}")
def read_media(media_id: str, user: dict = Depends(get_current_user)):
    """Serve the bytes back.

    Deliberately not scoped to ``owner_id``: a tool dropped into a shared task
    modal is meant to be seen by the rest of the team, so scoping reads to the
    uploader would show everyone else a broken image.  Being signed in is the
    boundary, which is the same one the preferences API uses.
    """
    media_id = _validate_id(media_id)
    with get_db() as conn:
        ensure_panel_media_schema(conn)
        row = conn.execute(
            "SELECT mime, data, filename FROM panel_media WHERE id = ?", (media_id,)
        ).fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="That file is no longer stored.")

    return Response(
        content=bytes(row["data"]),
        media_type=row["mime"],
        headers={
            # The id is a fresh uuid per upload and the bytes never change, so
            # this is safe to cache hard — it stops a board of 40 thumbnails
            # re-downloading on every render.
            "Cache-Control": "private, max-age=31536000, immutable",
            "Content-Disposition": f'inline; filename="{(row["filename"] or "file")[:120]}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/{media_id}", status_code=204)
def delete_media(media_id: str, user: dict = Depends(get_current_user)):
    """Only the uploader can remove a file, so one person tidying up cannot
    blank out the images on somebody else's board."""
    media_id = _validate_id(media_id)
    with get_db(write=True) as conn:
        ensure_panel_media_schema(conn)
        row = conn.execute("SELECT owner_id FROM panel_media WHERE id = ?", (media_id,)).fetchone()
        if not row:
            return Response(status_code=204)
        if row["owner_id"] != user["id"] and user.get("role") not in ("admin", "manager"):
            raise HTTPException(status_code=403, detail="Only the person who uploaded this can delete it.")
        conn.execute("DELETE FROM panel_media WHERE id = ?", (media_id,))
    return Response(status_code=204)


if __name__ == "__main__":
    # Self-check against a throwaway database, in the style used by
    # services/management_metrics_service.py and services/task_state_machine.py.
    # The claim worth proving is the one the tool depends on: bytes written by
    # one connection come back byte-for-byte from another, which is what makes a
    # hard refresh safe.
    import io as _io
    import tempfile
    from contextlib import contextmanager
    from pathlib import Path

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    _db = Path(tempfile.mkdtemp()) / "panel_media_check.db"

    @contextmanager
    def _throwaway_db():
        conn = sqlite3.connect(_db)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    get_db = _throwaway_db  # noqa: F811 - only for this self-check

    _owner = {"id": 7, "name": "Owner", "role": "employee"}
    _other = {"id": 9, "name": "Other", "role": "employee"}
    _who = {"user": _owner}

    _app = FastAPI()
    _app.dependency_overrides[get_current_user] = lambda: _who["user"]
    _app.include_router(router)
    _c = TestClient(_app)

    PNG = bytes.fromhex(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
        "890000000a49444154789c6360000002000100ffff03000006000557bfabd400"
        "00000049454e44ae426082"
    )

    up = _c.post(
        "/api/panel-media",
        files={"file": ("shot.png", _io.BytesIO(PNG), "image/png")},
        data={"width": "1", "height": "1"},
    )
    assert up.status_code == 201, up.text
    saved = up.json()
    assert len(saved["id"]) == 32 and saved["url"].endswith(saved["id"])
    assert saved["byte_size"] == len(PNG)

    got = _c.get(saved["url"])
    assert got.status_code == 200 and got.content == PNG, "bytes must round-trip exactly"
    assert got.headers["content-type"].startswith("image/png")

    # Reopen the file itself: the bytes are on disk, not in a process.
    _raw = sqlite3.connect(_db).execute(
        "SELECT data FROM panel_media WHERE id = ?", (saved["id"],)
    ).fetchone()
    assert _raw and bytes(_raw[0]) == PNG

    assert _c.post("/api/panel-media", files={"file": ("x.exe", _io.BytesIO(b"MZ"), "application/x-msdownload")}).status_code == 415
    assert _c.post("/api/panel-media", files={"file": ("e.png", _io.BytesIO(b""), "image/png")}).status_code == 400
    _big = _c.post("/api/panel-media", files={"file": ("b.mp4", _io.BytesIO(b"\0" * (MAX_UPLOAD_BYTES + 1)), "video/mp4")})
    assert _big.status_code == 413 and "Drive" in _big.json()["detail"]
    assert _c.get("/api/panel-media/nope").status_code == 400
    assert _c.get("/api/panel-media/" + "f" * 32).status_code == 404

    # A teammate can see a shared board, but cannot delete somebody else's file.
    _who["user"] = _other
    assert _c.get(saved["url"]).status_code == 200
    assert _c.delete(saved["url"]).status_code == 403

    _who["user"] = _owner
    assert _c.delete(saved["url"]).status_code == 204
    assert _c.get(saved["url"]).status_code == 404
    assert _c.delete(saved["url"]).status_code == 204, "deleting twice must not 500"

    # Regression guard for the broken-image bug.
    #
    # Everything above runs with get_current_user overridden, so it proves the
    # route works but NOT that a browser can reach it. A plain
    # `<img src="/api/panel-media/{id}">` sends no Authorization header -- the
    # token lives in localStorage -- so it is rejected and renders as a broken
    # image. The frontend therefore must wrap the src in `withToken()`
    # (frontend/src/components/designer/pipelineShared.tsx), which appends
    # `?token=` that get_current_user accepts as a fallback.
    #
    # If this route is ever made public, delete this assertion deliberately.
    # If auth is ever tightened to reject `?token=`, this assertion still passes
    # but every whiteboard image breaks -- so keep the two in step.
    _plain = FastAPI()
    _plain.include_router(router)
    assert TestClient(_plain, raise_server_exceptions=False).get(
        "/api/panel-media/" + "a" * 32
    ).status_code in (401, 403), (
        "this route must stay authenticated; the frontend reaches it via withToken()"
    )

    print("panel_media self-check passed")
