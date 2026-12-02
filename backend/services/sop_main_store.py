"""SOP Main application data in app.db; HTML is only the rendering template.

Seed import and legacy preference migration are additive and idempotent. Image
bytes are content-addressed BLOBs, never Base64 inside persisted workspace JSON.
The API hydrates data URLs for the isolated renderer and offline HTML export.
"""
import base64
import hashlib
import json
from pathlib import Path
import re

from fastapi import HTTPException
from database import get_db, get_user_db

RESOURCE_DIR = Path(__file__).resolve().parents[1] / "resources" / "sop_main"
PREFERENCE_KEY = "sop.main.workspace.v1"
DATA_SCRIPT = re.compile(r'(<script id="sop-data" type="application/json">)(.*?)(</script>)', re.S)
ASSET_PREFIX = "sop-main-asset:"
IMAGE_DATA = re.compile(r"^data:(image/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$")
MAX_WORKSPACE_BYTES = 20 * 1024 * 1024

SCHEMA = [
    "CREATE TABLE IF NOT EXISTS sop_main_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    """CREATE TABLE IF NOT EXISTS sop_main_sops (
        id TEXT PRIMARY KEY, department TEXT NOT NULL, title TEXT NOT NULL,
        position INTEGER NOT NULL, data_json TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS sop_main_steps (
        sop_id TEXT NOT NULL REFERENCES sop_main_sops(id), position INTEGER NOT NULL,
        data_json TEXT NOT NULL, PRIMARY KEY(sop_id, position))""",
    """CREATE TABLE IF NOT EXISTS sop_main_subtasks (
        sop_id TEXT NOT NULL REFERENCES sop_main_sops(id), position INTEGER NOT NULL,
        data_json TEXT NOT NULL, PRIMARY KEY(sop_id, position))""",
    "CREATE TABLE IF NOT EXISTS sop_main_documents (key TEXT PRIMARY KEY, data_json TEXT NOT NULL)",
    """CREATE TABLE IF NOT EXISTS sop_main_assets (
        id TEXT PRIMARY KEY, mime_type TEXT NOT NULL, content BLOB NOT NULL,
        byte_size INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""",
    """CREATE TABLE IF NOT EXISTS sop_main_workspaces (
        user_id INTEGER PRIMARY KEY, data_json TEXT NOT NULL,
        migrated_from TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""",
]


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def validate_workspace(value):
    if not isinstance(value, dict) or value.get("version") != 1 or not isinstance(value.get("data"), dict):
        raise HTTPException(400, "Invalid SOP Main workspace")
    try:
        encoded = _encode(value)
    except (TypeError, ValueError):
        raise HTTPException(400, "Workspace must contain valid JSON")
    if len(encoded.encode("utf-8")) > MAX_WORKSPACE_BYTES:
        raise HTTPException(413, "Workspace exceeds 20 MB. Export HTML to retain large screenshots.")


def _pack(value):
    """Extract images without accepting client-supplied references to private BLOBs."""
    assets = {}

    def walk(item):
        if isinstance(item, dict):
            return {key: walk(child) for key, child in item.items()}
        if isinstance(item, list):
            return [walk(child) for child in item]
        if isinstance(item, str):
            if item.startswith(ASSET_PREFIX):
                raise HTTPException(400, "Image references must be supplied as image data")
            if item.startswith("data:image/"):
                match = IMAGE_DATA.fullmatch(item)
                if not match:
                    raise HTTPException(400, "Invalid screenshot image data")
                mime, encoded = match.groups()
                try:
                    content = base64.b64decode(encoded.replace("\r", "").replace("\n", ""), validate=True)
                except ValueError:
                    raise HTTPException(400, "Invalid screenshot Base64 data")
                digest = hashlib.sha256(mime.encode() + b"\0" + content).hexdigest()
                assets[digest] = (mime, content)
                return ASSET_PREFIX + digest
        return item

    return walk(value), assets


def _insert_assets(conn, assets, *, table="sop_main_assets"):
    if table not in {"sop_main_assets", "sop_new_overview_assets"}:
        raise ValueError("Invalid SOP asset table")
    conn.executemany(
        f"INSERT OR IGNORE INTO {table}(id,mime_type,content,byte_size) VALUES(?,?,?,?)",
        [(key, mime, content, len(content)) for key, (mime, content) in assets.items()],
    )


def _hydrate(conn, value, *, table="sop_main_assets"):
    if table not in {"sop_main_assets", "sop_new_overview_assets"}:
        raise ValueError("Invalid SOP asset table")
    cache = {}

    def walk(item):
        if isinstance(item, dict):
            return {key: walk(child) for key, child in item.items()}
        if isinstance(item, list):
            return [walk(child) for child in item]
        if isinstance(item, str) and item.startswith(ASSET_PREFIX):
            key = item[len(ASSET_PREFIX):]
            if key not in cache:
                row = conn.execute(f"SELECT mime_type,content FROM {table} WHERE id=?", (key,)).fetchone()
                if not row:
                    raise RuntimeError("SOP screenshot data is missing; restore the database backup")
                cache[key] = f"data:{row['mime_type']};base64," + base64.b64encode(row["content"]).decode("ascii")
            return cache[key]
        return item

    return walk(value)


def _seeded(conn):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sop_main_meta'").fetchone():
        return False
    return bool(conn.execute("SELECT 1 FROM sop_main_meta WHERE key='seed_version'").fetchone())


def ensure_store():
    # No DDL/write-lock acquisition on normal page reads.
    with get_db() as conn:
        if _seeded(conn) and conn.execute("SELECT 1 FROM sop_main_documents WHERE key='referenceData'").fetchone():
            return
    seed = json.loads((RESOURCE_DIR / "seed.json").read_text(encoding="utf-8"))
    packed, assets = _pack(seed)
    with get_db(write=True, write_timeout_ms=5000) as conn:
        for statement in SCHEMA:
            conn.execute(statement)
        if _seeded(conn):
            # Additive upgrade for databases seeded before reference records
            # were extracted. Never reset existing SOPs or personal workspaces.
            conn.execute("INSERT OR IGNORE INTO sop_main_documents VALUES('referenceData',?)", (_encode(packed['referenceData']),))
            return
        _insert_assets(conn, assets)
        for position, sop in enumerate(packed["sops"]):
            fields = {key: value for key, value in sop.items() if key not in {"steps", "subtasks"}}
            conn.execute("INSERT INTO sop_main_sops VALUES(?,?,?,?,?)", (sop["id"], sop["department"], sop["title"], position, _encode(fields)))
            for table, key in [("sop_main_steps", "steps"), ("sop_main_subtasks", "subtasks")]:
                conn.executemany(f"INSERT INTO {table} VALUES(?,?,?)", [(sop["id"], i, _encode(value)) for i, value in enumerate(sop[key])])
        conn.executemany("INSERT INTO sop_main_documents VALUES(?,?)", [(key, _encode(value)) for key, value in packed.items() if key != "sops"])
        conn.execute("INSERT INTO sop_main_meta VALUES('seed_version','1.5.0')")


def read_library_data():
    ensure_store()
    with get_db() as conn:
        data = {row["key"]: json.loads(row["data_json"]) for row in conn.execute("SELECT * FROM sop_main_documents")}
        sops = []
        steps, subtasks = {}, {}
        for table, target in [("sop_main_steps", steps), ("sop_main_subtasks", subtasks)]:
            for row in conn.execute(f"SELECT * FROM {table} ORDER BY position"):
                target.setdefault(row["sop_id"], []).append(json.loads(row["data_json"]))
        for row in conn.execute("SELECT * FROM sop_main_sops ORDER BY position"):
            sop = json.loads(row["data_json"])
            sop.update(id=row["id"], title=row["title"], department=row["department"], steps=steps.get(row["id"], []), subtasks=subtasks.get(row["id"], []))
            sops.append(sop)
        data["sops"] = sops
        return _hydrate(conn, data)


def library_html():
    data = read_library_data()
    template = (RESOURCE_DIR / "library.html").read_text(encoding="utf-8")
    encoded = _encode(data).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    html, count = DATA_SCRIPT.subn(lambda match: match[1] + encoded + match[3], template)
    if count != 1:
        raise RuntimeError("SOP library template is missing its data placeholder")
    return html


def _legacy_rows(user_id=None):
    with get_user_db() as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_preferences'").fetchone():
            return []
        sql = "SELECT user_id,pref_value FROM user_preferences WHERE pref_key=?"
        params = [PREFERENCE_KEY]
        if user_id is not None:
            sql += " AND user_id=?"
            params.append(user_id)
        return [dict(row) for row in conn.execute(sql, params)]


def migrate_legacy_workspaces(user_id=None):
    ensure_store()
    migrated = 0
    for row in _legacy_rows(user_id):
        with get_db() as conn:
            if conn.execute("SELECT 1 FROM sop_main_workspaces WHERE user_id=?", (row["user_id"],)).fetchone():
                continue
        try:
            value = json.loads(row["pref_value"])
        except (TypeError, ValueError):
            raise HTTPException(409, "Legacy SOP workspace is invalid; original record was preserved")
        validate_workspace(value)
        packed, assets = _pack(value)
        with get_db(write=True, write_timeout_ms=5000) as conn:
            # Another request may have saved after the read: never overwrite it.
            if conn.execute("SELECT 1 FROM sop_main_workspaces WHERE user_id=?", (row["user_id"],)).fetchone():
                continue
            _insert_assets(conn, assets)
            conn.execute("INSERT INTO sop_main_workspaces(user_id,data_json,migrated_from) VALUES(?,?,'hitl.db:user_preferences')", (row["user_id"], _encode(packed)))
            migrated += 1
    return migrated


def get_workspace(user_id):
    ensure_store()
    with get_db() as conn:
        row = conn.execute("SELECT data_json FROM sop_main_workspaces WHERE user_id=?", (user_id,)).fetchone()
        if row:
            return _hydrate(conn, json.loads(row["data_json"]))
    migrate_legacy_workspaces(user_id)
    with get_db() as conn:
        row = conn.execute("SELECT data_json FROM sop_main_workspaces WHERE user_id=?", (user_id,)).fetchone()
        return _hydrate(conn, json.loads(row["data_json"])) if row else None


def save_workspace(user_id, value):
    validate_workspace(value)
    packed, assets = _pack(value)
    ensure_store()
    with get_db(write=True, write_timeout_ms=5000) as conn:
        _insert_assets(conn, assets)
        conn.execute("""INSERT INTO sop_main_workspaces(user_id,data_json) VALUES(?,?)
            ON CONFLICT(user_id) DO UPDATE SET data_json=excluded.data_json, updated_at=CURRENT_TIMESTAMP""", (user_id, _encode(packed)))
    return value


if __name__ == "__main__":
    ensure_store()
    print(f"Legacy workspaces migrated: {migrate_legacy_workspaces()}")
    with get_db() as conn:
        for table in ["sop_main_sops", "sop_main_steps", "sop_main_subtasks", "sop_main_assets", "sop_main_workspaces"]:
            print(f"{table}: {conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]}")
