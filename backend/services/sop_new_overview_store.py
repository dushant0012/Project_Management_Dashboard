"""Source-kit import for New Overview, independent of SOP Main's content.

The two requested panels and their linked popup dependencies are imported from
resources/sop_new_overview, mechanically extracted from the supplied kit.
"""
import hashlib
import json
from pathlib import Path

from database import get_db
from services.sop_main_store import DATA_SCRIPT, _encode, _pack, _hydrate, _insert_assets, validate_workspace

RESOURCE_DIR = Path(__file__).resolve().parents[1] / "resources" / "sop_new_overview"
DEPARTMENTS = ["Retail Customer Service", "Wholesale"]
ASSETS = "sop_new_overview_assets"
SCHEMA = [
    "CREATE TABLE IF NOT EXISTS sop_new_overview_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    """CREATE TABLE IF NOT EXISTS sop_new_overview_sops (
        id TEXT PRIMARY KEY, department TEXT NOT NULL, title TEXT NOT NULL,
        position INTEGER NOT NULL, in_department INTEGER NOT NULL,
        data_json TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS sop_new_overview_steps (
        sop_id TEXT NOT NULL REFERENCES sop_new_overview_sops(id), position INTEGER NOT NULL,
        data_json TEXT NOT NULL, PRIMARY KEY(sop_id,position))""",
    """CREATE TABLE IF NOT EXISTS sop_new_overview_subtasks (
        sop_id TEXT NOT NULL REFERENCES sop_new_overview_sops(id), position INTEGER NOT NULL,
        data_json TEXT NOT NULL, PRIMARY KEY(sop_id,position))""",
    "CREATE TABLE IF NOT EXISTS sop_new_overview_documents (key TEXT PRIMARY KEY, data_json TEXT NOT NULL)",
    """CREATE TABLE IF NOT EXISTS sop_new_overview_assets (
        id TEXT PRIMARY KEY, mime_type TEXT NOT NULL, content BLOB NOT NULL,
        byte_size INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""",
    """CREATE TABLE IF NOT EXISTS sop_new_overview_workspaces (
        user_id INTEGER PRIMARY KEY, data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""",
]


def _seeded(conn):
    return (conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sop_new_overview_meta'").fetchone()
            and conn.execute("SELECT 1 FROM sop_new_overview_meta WHERE key='source_sha256'").fetchone())


def ensure_store():
    with get_db() as conn:
        if _seeded(conn):
            return
    provenance = json.loads((RESOURCE_DIR / "provenance.json").read_text(encoding="utf-8"))
    for name, key in [("seed.json", "seedSha256"), ("library.html", "templateSha256")]:
        if hashlib.sha256((RESOURCE_DIR / name).read_bytes()).hexdigest() != provenance[key]:
            raise RuntimeError(f"New Overview source import checksum mismatch: {name}")
    seed = json.loads((RESOURCE_DIR / "seed.json").read_text(encoding="utf-8"))
    packed, assets = _pack(seed)
    with get_db(write=True, write_timeout_ms=5000) as conn:
        for statement in SCHEMA:
            conn.execute(statement)
        if _seeded(conn):
            return
        _insert_assets(conn, assets, table=ASSETS)
        for position, sop in enumerate(packed["sops"]):
            fields = {key: value for key, value in sop.items() if key not in {"steps", "subtasks"}}
            conn.execute("INSERT INTO sop_new_overview_sops VALUES(?,?,?,?,?,?)",
                         (sop["id"], sop["department"], sop["title"], position, int(sop["department"] in DEPARTMENTS), _encode(fields)))
            for table, key in [("sop_new_overview_steps", "steps"), ("sop_new_overview_subtasks", "subtasks")]:
                conn.executemany(f"INSERT INTO {table} VALUES(?,?,?)",
                                 [(sop["id"], i, _encode(value)) for i, value in enumerate(sop[key])])
        conn.executemany("INSERT INTO sop_new_overview_documents VALUES(?,?)",
                         [(key, _encode(value)) for key, value in packed.items() if key != "sops"])
        # Preserve any workspace saved by the earlier Main-backed implementation;
        # move its image dependencies too, without resetting the user's edits.
        for row in conn.execute("SELECT data_json FROM sop_new_overview_workspaces").fetchall():
            _, prior_assets = _pack(_hydrate(conn, json.loads(row["data_json"])))
            _insert_assets(conn, prior_assets, table=ASSETS)
        conn.executemany("INSERT INTO sop_new_overview_meta VALUES(?,?)", [
            ("source_sha256", provenance["sourceSha256"]),
            ("provenance", _encode(provenance)),
        ])


def read_library_data():
    ensure_store()
    with get_db() as conn:
        data = {row["key"]: json.loads(row["data_json"]) for row in conn.execute("SELECT * FROM sop_new_overview_documents")}
        steps, subtasks = {}, {}
        for table, target in [("sop_new_overview_steps", steps), ("sop_new_overview_subtasks", subtasks)]:
            for row in conn.execute(f"SELECT * FROM {table} ORDER BY position"):
                target.setdefault(row["sop_id"], []).append(json.loads(row["data_json"]))
        data["sops"] = []
        for row in conn.execute("SELECT * FROM sop_new_overview_sops ORDER BY position"):
            sop = json.loads(row["data_json"])
            sop.update(id=row["id"], department=row["department"], title=row["title"],
                       steps=steps.get(row["id"], []), subtasks=subtasks.get(row["id"], []))
            data["sops"].append(sop)
        return _hydrate(conn, data, table=ASSETS)


def library_html():
    data = read_library_data()
    data["libraryDepartments"] = DEPARTMENTS
    template = (RESOURCE_DIR / "library.html").read_text(encoding="utf-8")
    encoded = _encode(data).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    html, count = DATA_SCRIPT.subn(lambda match: match[1] + encoded + match[3], template)
    if count != 1:
        raise RuntimeError("New Overview source template is missing its data placeholder")
    return html


def get_workspace(user_id):
    ensure_store()
    with get_db() as conn:
        row = conn.execute("SELECT data_json FROM sop_new_overview_workspaces WHERE user_id=?", (user_id,)).fetchone()
        return _hydrate(conn, json.loads(row["data_json"]), table=ASSETS) if row else None


def save_workspace(user_id, value):
    validate_workspace(value)
    packed, assets = _pack(value)
    ensure_store()
    with get_db(write=True, write_timeout_ms=5000) as conn:
        _insert_assets(conn, assets, table=ASSETS)
        conn.execute("""INSERT INTO sop_new_overview_workspaces(user_id,data_json) VALUES(?,?)
            ON CONFLICT(user_id) DO UPDATE SET data_json=excluded.data_json, updated_at=CURRENT_TIMESTAMP""",
                     (user_id, _encode(packed)))
    return value
