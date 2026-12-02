"""Audit dashboard: every audit sheet becomes an editable, team-shared table.

The Merchant Center template owns shared checks. Audits with a parent_key in
AUDITS inherit those checks and keep their own results and locally added checks.
The template is seeded from the audit snapshot and owns the Google Sheet connection.

Every write bumps audit_versions in the same transaction; the access-updates
stream carries that revision so open tabs refresh without a reload.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import check_section_access, get_current_user, require_section, settings_user_names
from database import get_db
from routes.item_signals import clean as clean_signals
from services.item_subtasks import name_key, require_unique_subtask_names

router = APIRouter(prefix="/api/audits", tags=["audit-dashboard"])
SECTION = "audit"
SEED_DIR = Path(__file__).resolve().parent.parent / "data"
PRIORITIES = ["Critical", "High", "Medium", "Low"]
TEMPLATE_KEY = "merchant_center_template"
GOOGLE_HEALTH_KEY = "merchant_center"
TRACKING_FIELDS = {"status", "board_group", "owner", "last_checked", "next_check"}
COLLECTION_FIELDS = {"subtasks", "tags", "signals"}
EMPTY_SIGNALS = clean_signals({})

# key, label, kind ("text" | "long" | "dropdown"). Order = sheet column order.
AUDITS: dict[str, dict] = {
    TEMPLATE_KEY: {
        "label": "Merchant Center",
        "seed": GOOGLE_HEALTH_KEY,
        # Every check of this audit has an ID like MC-001. Sync and write-back only touch those,
        # so connecting the wrong tab (e.g. SEO Audit, TSEO-…) can never mix two audits.
        "code_prefix": "MC-",
        "fields": [
            {"key": "code", "label": "ID", "kind": "text"},
            {"key": "main_category", "label": "Main Category", "kind": "text"},
            {"key": "subcategory", "label": "Subcategory", "kind": "text"},
            {"key": "check", "label": "Error / What to Check", "kind": "long"},
            {"key": "tool", "label": "Exact Tool & Where to Look", "kind": "long"},
            {"key": "meaning", "label": "What It Means / What to Count", "kind": "long"},
            {"key": "pass_criteria", "label": "Pass Criteria", "kind": "long"},
            {"key": "priority", "label": "Priority", "kind": "dropdown", "options": PRIORITIES},
        ],
    },
}
AUDITS[GOOGLE_HEALTH_KEY] = {
    **AUDITS[TEMPLATE_KEY], "parent_key": TEMPLATE_KEY, "local_code_prefix": "GH-",
}
HEALTH_AUDIT_KEYS = {
    kind: f"{TEMPLATE_KEY}_{kind}"
    for kind in ("inventory", "customer_service", "listings", "returns", "oos", "images", "product_sync", "pick_desk", "vendor_tracker",
             "incoming_batch", "missing_items", "listing_queue", "vendor_coverage", "product_listing", "verified_sources",
             "ads_campaigns", "ads_adsets", "ads_ads", "ads_live_conversions", "ads_order_tracking", "shipstation_exceptions", "order_shipping", "order_shipping_requests", "order_shipping_exceptions",
             "order_shipping_vchecks", "order_shipping_vendors", "order_shipping_runs", "order_shipping_ignore",
             "seo_issues", "seo_pages", "seo_sitemaps", "seo_enhancements", "google_listing_health", "klaviyo_overview")
}
for kind, key in HEALTH_AUDIT_KEYS.items():
    AUDITS[key] = {**AUDITS[TEMPLATE_KEY], "parent_key": TEMPLATE_KEY,
                   "label": kind.replace("_", " ").title(), "health_child": kind}
EMAIL_SOURCES = {"tdo": "TDO", "wdo": "WDO", "kos": "KOS", "im": "IM", "klaviyo": "Klaviyo"}
EMAIL_AUDIT_KEYS = {f"email_{source}": f"{TEMPLATE_KEY}_email_{source}" for source in EMAIL_SOURCES}
HUB_AUDIT_KEYS = {**HEALTH_AUDIT_KEYS, **EMAIL_AUDIT_KEYS}
for source, label in EMAIL_SOURCES.items():
    AUDITS[EMAIL_AUDIT_KEYS[f"email_{source}"]] = {
        **AUDITS[TEMPLATE_KEY], "parent_key": TEMPLATE_KEY, "label": f"Email · {label}",
        "health_child": f"email_{source}"}

# The Master Template is a second parent with the same engine: its own items and board columns, no Google Sheet,
# edited with Products access. Each Wholesale store is a child with its own status per item, the way each email
# source is a child of the Audit Template.
MASTER_KEY = "master_template"
AUDITS[MASTER_KEY] = {
    "label": "Master Template",
    "code_prefix": "MT-",
    "sheet": False,
    "section": "products",
    "listed": False,
    "fields": [
        {"key": "code", "label": "ID", "kind": "text"},
        {"key": "main_category", "label": "Category", "kind": "text"},
        {"key": "subcategory", "label": "Subcategory", "kind": "text"},
        {"key": "check", "label": "Item", "kind": "long"},
        {"key": "tool", "label": "Where / how", "kind": "long"},
        {"key": "meaning", "label": "Notes", "kind": "long"},
        {"key": "pass_criteria", "label": "Done when", "kind": "long"},
        {"key": "priority", "label": "Priority", "kind": "dropdown", "options": PRIORITIES},
    ],
}
WHOLESALE_STORES = {"faire": "FAIRE", "tdo": "TDO", "wdo": "WDO", "kos": "KOS", "ia": "IA"}
WHOLESALE_AUDIT_KEYS = {f"wholesale_{store}": f"{MASTER_KEY}_wholesale_{store}" for store in WHOLESALE_STORES}
for store, label in WHOLESALE_STORES.items():
    AUDITS[WHOLESALE_AUDIT_KEYS[f"wholesale_{store}"]] = {
        **AUDITS[MASTER_KEY], "parent_key": MASTER_KEY, "label": f"Wholesale · {label}",
        "health_child": f"wholesale_{store}", "section": "w_list"}
HUB_AUDIT_KEYS = {**HUB_AUDIT_KEYS, **WHOLESALE_AUDIT_KEYS}
# Children shown as one list per store or source: an item keeps its board column when its status changes.
STORE_LIST_CHILDREN = frozenset(EMAIL_AUDIT_KEYS.values()) | frozenset(WHOLESALE_AUDIT_KEYS.values())


def _section_of(audit_key: str) -> str:
    return AUDITS.get(audit_key, {}).get("section", SECTION)


def audit_route_user(audit_key: str, user: dict = Depends(get_current_user)) -> dict:
    """View access for /api/audits/{audit_key}/…: the Audit Template needs Audit, the Master Template Products."""
    if not check_section_access(user, _section_of(audit_key)):
        raise HTTPException(403, f"Access denied for section: {_section_of(audit_key)}")
    return user


def audit_route_editor(audit_key: str, user: dict = Depends(get_current_user)) -> dict:
    if not check_section_access(user, _section_of(audit_key), need_edit=True):
        raise HTTPException(403, f"Access denied for section: {_section_of(audit_key)}")
    return user


def ensure_audit_schema() -> None:
    with get_db(write=True) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS audit_items (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            audit_key  TEXT NOT NULL,
            data_json  TEXT NOT NULL DEFAULT '{}',
            position   REAL NOT NULL DEFAULT 0,
            created_by TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_by TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            deleted_at TEXT,
            template_item_id INTEGER REFERENCES audit_items(id),
            status_overridden INTEGER NOT NULL DEFAULT 0
        )""")
        _ensure_activity(conn)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(audit_items)")}
        if "template_item_id" not in columns:
            conn.execute("ALTER TABLE audit_items ADD COLUMN template_item_id INTEGER REFERENCES audit_items(id)")
        if "status_overridden" not in columns:
            conn.execute("ALTER TABLE audit_items ADD COLUMN status_overridden INTEGER NOT NULL DEFAULT 0")
            conn.execute("""UPDATE audit_items AS child SET status_overridden = 1 WHERE EXISTS (
                SELECT 1 FROM audit_items template WHERE template.id = child.template_item_id
                AND (COALESCE(json_extract(child.data_json, '$.status'), 'open')
                    <> COALESCE(json_extract(template.data_json, '$.status'), 'open') OR EXISTS (
                        SELECT 1 FROM audit_item_activity activity WHERE activity.item_id = child.id
                        AND activity.body LIKE 'changed status from %'
                    ))
            )""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_items_key ON audit_items(audit_key, deleted_at, position)")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_items_template ON audit_items(template_item_id, audit_key)")
        conn.execute("CREATE TABLE IF NOT EXISTS audit_versions (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL DEFAULT 0)")
        conn.execute("INSERT OR IGNORE INTO audit_versions (id, revision) VALUES (1, 0)")
        conn.execute(f"""CREATE TABLE IF NOT EXISTS audit_board_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT NOT NULL,
            audit_key TEXT NOT NULL DEFAULT '{TEMPLATE_KEY}', archived_at TEXT
        )""")
        group_columns = {row[1] for row in conn.execute("PRAGMA table_info(audit_board_groups)")}
        if "audit_key" not in group_columns:
            conn.execute(f"ALTER TABLE audit_board_groups ADD COLUMN audit_key TEXT NOT NULL DEFAULT '{TEMPLATE_KEY}'")
        if "archived_at" not in group_columns:
            conn.execute("ALTER TABLE audit_board_groups ADD COLUMN archived_at TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_board_groups_key ON audit_board_groups(audit_key, id)")
        conn.execute("""CREATE TABLE IF NOT EXISTS audit_hidden_board_columns (
            audit_key TEXT NOT NULL, column_key TEXT NOT NULL, native_column_key TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (audit_key, column_key)
        )""")
        # Custom columns added on an audit table ("Add column") are live too.
        bump = "UPDATE audit_versions SET revision = revision + 1 WHERE id = 1;"
        for event in ("INSERT", "UPDATE", "DELETE"):
            ref = "OLD" if event == "DELETE" else "NEW"
            conn.execute(f"""CREATE TRIGGER IF NOT EXISTS audit_rev_panel_columns_{event.lower()}
                AFTER {event} ON panel_custom_columns WHEN {ref}.panel_key LIKE 'audit%' BEGIN {bump} END""")
            conn.execute(f"""CREATE TRIGGER IF NOT EXISTS audit_rev_panel_values_{event.lower()}
                AFTER {event} ON panel_custom_values
                WHEN (SELECT panel_key FROM panel_custom_columns WHERE id = {ref}.column_id) LIKE 'audit%'
                BEGIN {bump} END""")
        _migrate_shared_checks(conn)
        _seed(conn)
        for child_key, audit in AUDITS.items():
            if (parent_key := audit.get("parent_key")) and PUSH_NEW_CHECKS_TO_CHILDREN:
                _seed_child(conn, parent_key, child_key)
        _baseline_opt_in_children(conn)


STATUS_LABELS = {"error": "Error", "warning": "Warning", "passed": "Passed", "open": "Not checked"}
def _ensure_activity(conn) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS audit_item_activity (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id    INTEGER NOT NULL,
        body       TEXT NOT NULL,
        actor      TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_activity_item ON audit_item_activity(item_id, id)")


def _log(conn, item_id: int, user: dict, body: str) -> None:
    conn.execute("INSERT INTO audit_item_activity (item_id, body, actor) VALUES (?, ?, ?)", (item_id, body, _who(user)))


def _short(value: str) -> str:
    value = (value or "").strip()
    return f"“{value[:60]}…”" if len(value) > 60 else f"“{value}”"


def _change_line(audit: dict, field: str, old: str, new: str) -> str | None:
    """One readable line for a field change, or None when nothing changed."""
    if (old or "") == (new or ""):
        return None
    label = next((f["label"] for f in audit["fields"] if f["key"] == field), field.replace("_", " "))
    if field == "status":
        return f"changed status from {STATUS_LABELS.get(old or 'open', old)} to {STATUS_LABELS.get(new, new)}"
    if field == "board_group":
        return "moved this check to a board group" if new else "removed this check from its board group"
    if field == "owner":
        return f"set the owner to {new}" if new else "removed the owner"
    if field in ("last_checked", "next_check"):
        word = "last checked" if field == "last_checked" else "next check"
        return f"set {word} to {new}" if new else f"cleared {word}"
    if field == "tags":
        tags = json.loads(new or "[]")
        return "updated tags: " + ", ".join(tags) if tags else "removed all tags"
    if field == "subtasks":
        items = json.loads(new or "[]")
        return f"updated subtasks ({sum(1 for i in items if i.get('done'))}/{len(items)} done)"
    if field == "signals":
        return "updated signals"
    if field in ("check", "tool", "meaning", "pass_criteria"):
        return f"edited {label}"
    return f"changed {label} from {_short(old) if old else '—'} to {_short(new) if new else '—'}"


def revision(conn) -> int:
    # Read by the shared access stream: a missing table must never break it.
    try:
        row = conn.execute("SELECT revision FROM audit_versions WHERE id = 1").fetchone()
    except Exception:
        return 0
    return int(row[0]) if row else 0


def _bump(conn) -> None:
    conn.execute("UPDATE audit_versions SET revision = revision + 1 WHERE id = 1")


def _audit(audit_key: str) -> dict:
    audit = AUDITS.get(audit_key)
    if not audit:
        raise HTTPException(404, "Unknown audit")
    return audit


def _public_audit(audit_key: str) -> None:
    if _audit(audit_key).get("health_child"):
        raise HTTPException(404, "Unknown audit")


def _who(user: dict) -> str:
    return user.get("name") or user.get("email") or str(user.get("id"))


def _seed(conn) -> None:
    """Once per audit: any row ever stored (even deleted) means it is seeded."""
    for key, audit in AUDITS.items():
        if "parent_key" in audit:
            continue
        if conn.execute("SELECT 1 FROM audit_items WHERE audit_key = ? LIMIT 1", (key,)).fetchone():
            continue
        path = SEED_DIR / f"audit_{audit.get('seed', key)}.json"
        rows = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
        conn.executemany(
            "INSERT INTO audit_items (audit_key, data_json, position, created_by, updated_by) VALUES (?, ?, ?, 'seed', 'seed')",
            [(key, json.dumps(row), i) for i, row in enumerate(rows)],
        )
        if rows:
            _bump(conn)


def _migrate_shared_checks(conn) -> None:
    """Keep existing Google health IDs and progress when splitting the shared board."""
    if conn.execute("SELECT 1 FROM audit_items WHERE audit_key = ? LIMIT 1", (TEMPLATE_KEY,)).fetchone():
        return
    rows = conn.execute("SELECT * FROM audit_items WHERE audit_key = ? ORDER BY id", (GOOGLE_HEALTH_KEY,)).fetchall()
    if not rows:
        return
    signals = {row["item_key"]: row["value"] for row in conn.execute(
        "SELECT item_key, value FROM item_overrides WHERE scope = 'audit' AND field = 'signals'")}
    for row in rows:
        data = _data(row)
        has_result = bool(data.get("status"))
        signal_value = signals.get(str(row["id"]))
        if signal_value:
            data["signals"] = json.dumps(clean_signals(json.loads(signal_value)))
            conn.execute("UPDATE audit_items SET data_json = ? WHERE id = ?", (json.dumps(data), row["id"]))
        for field in TRACKING_FIELDS:
            data.pop(field, None)
        _reset_subtask_completion(data)
        parent_id = conn.execute("""INSERT INTO audit_items
            (audit_key, data_json, position, created_by, created_at, updated_by, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (TEMPLATE_KEY, json.dumps(data), row["position"], row["created_by"], row["created_at"],
             row["updated_by"], row["updated_at"], row["deleted_at"])).lastrowid
        # Legacy deleted rows have existing Google health Recycle Bin entries. Keep their
        # restore behavior local and retain a parent tombstone so sheet sync cannot re-add them.
        if row["deleted_at"] is None:
            conn.execute("UPDATE audit_items SET template_item_id = ?, status_overridden = ? WHERE id = ?", (parent_id, has_result, row["id"]))
    _migrate_shared_columns(conn)
    _bump(conn)


def audit_panel_key(audit_key: str) -> str:
    return f"audit.{audit_key}_hub"


def _migrate_shared_columns(conn) -> None:
    old_panel = audit_panel_key(GOOGLE_HEALTH_KEY)
    conn.execute("UPDATE panel_custom_columns SET panel_key = ? WHERE panel_key = ?", (audit_panel_key(TEMPLATE_KEY), old_panel))
    conn.execute("""INSERT INTO panel_custom_values (column_id, row_key, value, updated_by, updated_at)
        SELECT value.column_id, CAST(item.template_item_id AS TEXT) || substr(value.row_key, length(CAST(item.id AS TEXT)) + 1),
               value.value, value.updated_by, value.updated_at
        FROM panel_custom_values value
        JOIN panel_custom_columns col ON col.id = value.column_id AND col.panel_key = ?
        JOIN audit_items item ON item.audit_key = ? AND item.id = CAST(value.row_key AS INTEGER)
        WHERE item.template_item_id IS NOT NULL""", (audit_panel_key(TEMPLATE_KEY), GOOGLE_HEALTH_KEY))


def _reset_subtask_completion(data: dict) -> None:
    if data.get("subtasks"):
        data["subtasks"] = json.dumps([{**step, "done": False} for step in json.loads(data["subtasks"])])


def _front_position(conn, audit_key: str) -> float:
    # Negative positions stack newly added cards above checks in the imported order.
    return conn.execute("SELECT MIN(0, COALESCE(MIN(position), 0)) - 1 FROM audit_items WHERE audit_key = ?",
                        (audit_key,)).fetchone()[0]


# Children that start empty: they inherit only checks added to the template after they were linked, not the ones already there.
OPT_IN_CHILDREN = tuple(HEALTH_AUDIT_KEYS[kind] for kind in (
    "pick_desk", "vendor_tracker", "incoming_batch", "missing_items", "listing_queue", "vendor_coverage", "product_listing", "verified_sources", "ads_campaigns", "ads_adsets", "ads_ads", "ads_live_conversions", "ads_order_tracking", "shipstation_exceptions", "seo_issues", "seo_pages", "seo_sitemaps", "seo_enhancements", "google_listing_health", "klaviyo_overview"))


def _baseline_opt_in_children(conn) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS audit_child_baseline (audit_key TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')))")
    for child_key in OPT_IN_CHILDREN:
        if conn.execute("SELECT 1 FROM audit_child_baseline WHERE audit_key = ?", (child_key,)).fetchone():
            continue
        parent_key = AUDITS[child_key]["parent_key"]
        # Hide copies seeded before the baseline existed, and keep the unique index from seeding the rest.
        conn.execute("UPDATE audit_items SET deleted_at = datetime('now') WHERE audit_key = ? AND template_item_id IS NOT NULL AND deleted_at IS NULL", (child_key,))
        conn.execute("""INSERT INTO audit_items (audit_key, data_json, position, created_by, updated_by, template_item_id, deleted_at)
            SELECT ?, template.data_json, template.position, template.created_by, template.updated_by, template.id, datetime('now')
            FROM audit_items template LEFT JOIN audit_items child ON child.template_item_id = template.id AND child.audit_key = ?
            WHERE template.audit_key = ? AND template.deleted_at IS NULL AND child.id IS NULL""", (child_key, child_key, parent_key))
        conn.execute("INSERT INTO audit_child_baseline (audit_key) VALUES (?)", (child_key,))


def _seed_child(conn, parent_key: str, child_key: str, item_id: int | None = None) -> None:
    templates = conn.execute("""SELECT template.* FROM audit_items template
        LEFT JOIN audit_items child ON child.template_item_id = template.id AND child.audit_key = ?
        WHERE template.audit_key = ? AND template.deleted_at IS NULL AND child.id IS NULL
        AND template.id = COALESCE(?, template.id)
        ORDER BY template.id""", (child_key, parent_key, item_id)).fetchall()
    copies = []
    for template in templates:
        data = _data(template)
        _reset_subtask_completion(data)
        position = template["position"]
        if item_id is not None and position < 0:
            position = _front_position(conn, child_key)
        copies.append((child_key, json.dumps(data), position, template["created_by"], template["updated_by"], template["id"]))
    conn.executemany("""INSERT INTO audit_items
        (audit_key, data_json, position, created_by, updated_by, template_item_id) VALUES (?, ?, ?, ?, ?, ?)""", copies)
    if item_id is None and copies:
        _bump(conn)


# New checks added to the Audit Template no longer go into its child pages (health pages, Pick Desk, Product Errors tabs, Ads…).
# Rows that were already copied stay linked, so edits and deletes of those still follow the template. Set to True to bring the old behaviour back.
PUSH_NEW_CHECKS_TO_CHILDREN = False
# Nothing else from the Audit Template reaches a child page either: its edits, deletes, custom columns and board groups stay on the
# template. (Checks already copied into a child stay there as that child's own rows.) Set to True to share them again.
SHARE_TEMPLATE_WITH_CHILDREN = False


def _inherit_check(conn, audit_key: str, item_id: int) -> None:
    if not PUSH_NEW_CHECKS_TO_CHILDREN:
        return
    for child_key, audit in AUDITS.items():
        if audit.get("parent_key") == audit_key:
            _seed_child(conn, audit_key, child_key, item_id)


def _visible_items() -> str:
    """The rows of one audit: its own, and (only while sharing) never one whose template check was deleted."""
    return ("FROM audit_items item\n    LEFT JOIN audit_items template ON template.id = item.template_item_id\n"
            "    WHERE item.audit_key = ? AND item.deleted_at IS NULL"
            + (" AND template.deleted_at IS NULL" if SHARE_TEMPLATE_WITH_CHILDREN else ""))


def _check_column(data: dict) -> str:
    status = data.get("status")
    return data.get("board_group") or (status if status in STATUS_LABELS else "open")


def require_available_check_name(conn, audit_key: str, title: str, *,
                                 audit_column: str | None = None, health_column: str | None = None,
                                 exclude_id: int | None = None) -> None:
    normalized = name_key(title)
    if not normalized:
        return
    message = f'A check named "{title.strip()}" already exists in this column.'
    if audit_column is not None:
        rows = conn.execute("""SELECT item.id, json_extract(item.data_json, '$.check') AS title,
            json_extract(item.data_json, '$.status') AS status, json_extract(item.data_json, '$.board_group') AS board_group """
            + _visible_items(), (audit_key,))
        for row in rows:
            if row["id"] != exclude_id and name_key(row["title"]) == normalized and _check_column(dict(row)) == audit_column:
                raise HTTPException(409, message)
    kind = AUDITS[audit_key].get("health_child")
    manual_column = health_column or (f"audit:{audit_column}" if audit_column else None)
    if kind and manual_column:
        manual = conn.execute("""SELECT COALESCE(title.value, item.title) AS title FROM item_manual item
            LEFT JOIN item_overrides title ON title.scope = item.scope AND title.item_key = 'manual:' || item.id AND title.field = 'title'
            WHERE item.scope = ? AND item.column_key = ?
            AND NOT EXISTS (SELECT 1 FROM audit_hidden_board_columns hidden
                            WHERE hidden.audit_key = ? AND hidden.native_column_key = item.column_key)""",
            (f"ops_health:{kind}", manual_column, audit_key))
        if any(name_key(row["title"]) == normalized for row in manual):
            raise HTTPException(409, message)


def live_item(conn, audit_key: str, item_id: int):
    row = conn.execute("SELECT item.* " + _visible_items() + " AND item.id = ?", (audit_key, item_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Check not found")
    return row


def panel_item_links(conn, audit_key: str) -> dict[int, int | None]:
    return {row["id"]: row["template_item_id"] for row in conn.execute(
        "SELECT item.id, item.template_item_id " + _visible_items(), (audit_key,))}


def _data(row) -> dict:
    return json.loads(row["data_json"] or "{}")


def _out(row) -> dict:
    return {"id": row["id"], "data": _data(row), "updated_by": row["updated_by"], "updated_at": row["updated_at"]}


@router.get("")
def list_audits(user: dict = Depends(require_section(SECTION))):
    return {"audits": [{"key": k, "label": a["label"]} for k, a in AUDITS.items()
                       if not a.get("health_child") and a.get("listed", True)]}


def health_audit_items(audit_key: str) -> list[dict]:
    with get_db() as conn:
        rows = conn.execute("SELECT item.* " + _visible_items() + " ORDER BY item.position, item.id", (audit_key,)).fetchall()
        fields: dict[int, list[dict]] = {}
        for row in () if not SHARE_TEMPLATE_WITH_CHILDREN else conn.execute("""SELECT child.id, col.label, value.value FROM audit_items child
            JOIN panel_custom_values value ON value.row_key = CAST(child.template_item_id AS TEXT)
            JOIN panel_custom_columns col ON col.id = value.column_id
            WHERE child.audit_key = ? AND col.panel_key = ? AND col.archived_at IS NULL AND value.value <> ''
            ORDER BY col.sort_order, col.id""", (audit_key, audit_panel_key(AUDITS[audit_key].get("parent_key", TEMPLATE_KEY)))):
            fields.setdefault(row["id"], []).append({"label": row["label"], "value": row["value"]})
        return [{**_out(row), "position": row["position"], "inherited": row["template_item_id"] is not None, "custom_fields": fields.get(row["id"], [])}
                for row in rows]


@router.get("/{audit_key}/items", dependencies=[Depends(_public_audit)])
def list_items(audit_key: str, user: dict = Depends(audit_route_user)):
    audit = _audit(audit_key)
    with get_db() as conn:
        rows = conn.execute("SELECT item.* " + _visible_items() + " ORDER BY item.position, item.id", (audit_key,)).fetchall()
        rev = revision(conn)
        groups = board_groups(audit_key, conn)
        hidden_columns = hidden_board_columns(audit_key, conn)
        # Owners are picked from Settings › User management (active people only).
        people = settings_user_names()
    return {
        "people": people,
        "audit": {"key": audit_key, "label": audit["label"], "fields": audit["fields"],
                  "code_prefix": audit.get("local_code_prefix", audit.get("code_prefix")),
                  "parent_key": audit.get("parent_key"),
                  # The page draws a parent (shared with child pages) or a child from these, and hides the Google
                  # Sheet connection for a template without one.
                  "has_children": any(other.get("parent_key") == audit_key for other in AUDITS.values()),
                  "sheet": audit.get("sheet", True)},
        "items": [_out(r) for r in rows],
        "board_groups": groups,
        "hidden_board_columns": hidden_columns,
        "revision": rev,
        "can_edit": check_section_access(user, _section_of(audit_key), need_edit=True),
    }


def _group_scopes(audit_key: str) -> tuple[str, str]:
    return (_audit(audit_key).get("parent_key", audit_key) if SHARE_TEMPLATE_WITH_CHILDREN else audit_key), audit_key


def board_groups(audit_key: str, conn=None) -> list[dict]:
    if conn is None:
        with get_db() as db:
            return board_groups(audit_key, db)
    parent_key, own_key = _group_scopes(audit_key)
    return [{"key": f"group-{row['id']}", "label": row["name"], "color": row["color"]}
            for row in conn.execute("""SELECT * FROM audit_board_groups WHERE audit_key IN (?, ?) AND archived_at IS NULL
                ORDER BY audit_key <> ?, id""", (parent_key, own_key, parent_key))]


def hidden_board_columns(audit_key: str, conn=None) -> dict[str, str]:
    if conn is None:
        with get_db() as db:
            return hidden_board_columns(audit_key, db)
    return {row["column_key"]: row["native_column_key"] for row in conn.execute(
        "SELECT column_key, native_column_key FROM audit_hidden_board_columns WHERE audit_key = ?", (audit_key,))}


class BoardGroupIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    color: str = Field(default="#64748B", pattern=r"^#[0-9A-Fa-f]{6}$")


@router.post("/{audit_key}/board-groups", status_code=201, dependencies=[Depends(_public_audit)])
def create_board_group(audit_key: str, payload: BoardGroupIn, user: dict = Depends(audit_route_editor)):
    name = " ".join(payload.name.split())
    if not name:
        raise HTTPException(422, "Enter a group name")
    with get_db(write=True) as conn:
        existing = [*STATUS_LABELS.values(), *(group["label"] for group in board_groups(audit_key, conn))]
        if any(label.casefold() == name.casefold() for label in existing):
            raise HTTPException(409, "A group already has that name")
        item_id = conn.execute("INSERT INTO audit_board_groups (audit_key, name, color) VALUES (?, ?, ?)",
                               (audit_key, name, payload.color)).lastrowid
        _bump(conn)
    return {"key": f"group-{item_id}", "label": name, "color": payload.color}


def _check_group(conn, audit_key: str, value: str) -> None:
    if not value:
        return
    if not conn.execute("SELECT 1 FROM audit_board_groups WHERE id = ? AND audit_key IN (?, ?) AND archived_at IS NULL",
                        (int(value.removeprefix("group-")), *_group_scopes(audit_key))).fetchone():
        raise HTTPException(422, "Unknown audit board group")


class ItemIn(BaseModel):
    data: dict[str, str] = Field(default_factory=dict)


class FieldIn(BaseModel):
    field: str = Field(min_length=1, max_length=60)
    value: str = Field(default="", max_length=20000)
    previous_value: str | None = Field(default=None, max_length=20000)


# Kept on every check but not sheet columns (sir, Loom 3: the pop-up has
# "just Tags and Subtasks"). Stored as JSON text in data_json like any field,
# so the one-field-at-a-time write and the live revision work unchanged.
# Tracking fields from template E's audit hub, kept per check (not sheet columns):
# status, owner, last checked and next check. A check starts as "open" (Not checked).
EXTRA_FIELDS = COLLECTION_FIELDS | TRACKING_FIELDS
STATUSES = ("error", "warning", "passed", "open")
MAX_TAGS, MAX_SUBTASKS = 30, 100


def _valid_extra(key: str, value: str) -> str:
    if key == "board_group":
        if value and not re.fullmatch(r"group-[1-9][0-9]{0,17}", value):
            raise HTTPException(422, "Unknown audit board group")
        return value
    if key == "status":
        if value not in STATUSES:
            raise HTTPException(422, "status must be error, warning, passed or open")
        return value
    if key == "owner":
        if len(value) > 120:
            raise HTTPException(422, "owner is too long")
        return value.strip()
    if key in ("last_checked", "next_check"):
        if value and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            raise HTTPException(422, f"{key} must be a date (YYYY-MM-DD)")
        return value
    try:
        parsed = json.loads(value or ("{}" if key == "signals" else "[]"))
    except ValueError:
        raise HTTPException(422, f"{key} must be valid JSON")
    if key == "signals":
        return json.dumps(clean_signals(parsed))
    if not isinstance(parsed, list):
        raise HTTPException(422, f"{key} must be a JSON list")
    if key == "tags":
        tags = []
        for tag in parsed:
            if not isinstance(tag, str) or not tag.strip() or len(tag) > 60:
                raise HTTPException(422, "Each tag must be 1-60 characters")
            if tag.strip().lower() not in {t.lower() for t in tags}:
                tags.append(tag.strip())
        if len(tags) > MAX_TAGS:
            raise HTTPException(422, f"A check can hold {MAX_TAGS} tags at most")
        return json.dumps(tags)
    items = []
    seen = set()
    for item in parsed:
        if (not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]
                or not isinstance(item.get("text"), str) or not item["text"].strip() or len(item["text"]) > 500):
            raise HTTPException(422, "Each subtask needs an id and 1-500 characters of text")
        step_id = item["id"][:40]
        if step_id in seen:
            raise HTTPException(422, "Each subtask needs a unique ID")
        seen.add(step_id)
        items.append({"id": step_id, "text": item["text"].strip(), "done": bool(item.get("done"))})
    if len(items) > MAX_SUBTASKS:
        raise HTTPException(422, f"A check can hold {MAX_SUBTASKS} subtasks at most")
    return json.dumps(items)


def _clean(audit: dict, data: dict[str, str]) -> dict[str, str]:
    keys = {f["key"] for f in audit["fields"]}
    unknown = set(data) - keys - EXTRA_FIELDS
    if unknown:
        raise HTTPException(422, f"Unknown field: {sorted(unknown)[0]}")
    return {k: _valid_extra(k, str(v)) if k in EXTRA_FIELDS else str(v)[:20000] for k, v in data.items()}


def _merge_collection(field: str, current: str, before: str, after: str, *, inherit: bool = False) -> str:
    """Apply only the change the editor made, including when the displayed list was stale."""
    if field == "signals":
        values, old, new = ({**EMPTY_SIGNALS, **json.loads(raw or "{}")} for raw in (current, before, after))
        for name in ("light", "auto", "stage"):
            if new[name] != old[name]:
                values[name] = new[name]
        for name in ("flags", "tags"):
            values[name] = json.loads(_merge_collection("tags", *(json.dumps(group[name]) for group in (values, old, new))))
        return json.dumps(values)

    def keyed(raw):
        values = json.loads(raw or "[]")
        if field == "subtasks":
            return {step["id"]: step for step in values}
        return {tag.casefold(): tag for tag in values}

    values, old, new = keyed(current), keyed(before), keyed(after)
    for key in old.keys() - new.keys():
        values.pop(key, None)
    for key, value in new.items():
        if key not in old:
            if inherit and field == "subtasks":
                value = {**value, "done": False}
            values.setdefault(key, value)
        elif key in values and value != old[key]:
            if field == "tags":
                values[key] = value
            else:
                fields = ("text",) if inherit else ("text", "done")
                values[key] = {**values[key], **{name: value[name] for name in fields if old[key][name] != value[name]}}
    # Reorder the edited entries in place, leaving additions from other editors in the list.
    if tuple(old) != tuple(new):
        submitted = iter(key for key in new if key in values)
        order = [next(submitted) if key in new else key for key in values]
        return json.dumps([values[key] for key in order])
    return json.dumps(list(values.values()))


def _inherit_changes(conn, item_id: int, before: dict, changes: dict, actor: str) -> None:
    if not SHARE_TEMPLATE_WITH_CHILDREN:
        return
    shared = {field: value for field, value in changes.items() if field not in TRACKING_FIELDS}
    placement = {field: changes[field] for field in ("status", "board_group") if field in changes}
    if not shared and not placement:
        return
    children = conn.execute("SELECT id, data_json, status_overridden FROM audit_items WHERE template_item_id = ?", (item_id,)).fetchall()
    for child in children:
        data = _data(child)
        inherited = {}
        for field, value in shared.items():
            if field in COLLECTION_FIELDS:
                value = _merge_collection(field, data.get(field, ""), before.get(field, ""), value, inherit=True)
            inherited[field] = value
        if not child["status_overridden"]:
            inherited.update(placement)
        if not inherited:
            continue
        conn.execute("""UPDATE audit_items SET data_json = json_patch(data_json, ?), updated_by = ?,
            updated_at = datetime('now') WHERE id = ?""", (json.dumps(inherited), actor, child["id"]))


@router.post("/{audit_key}/items", dependencies=[Depends(_public_audit)])
def create_item(audit_key: str, payload: ItemIn, user: dict = Depends(audit_route_editor)):
    return create_check(audit_key, payload, user)


def create_check(audit_key: str, payload: ItemIn, user: dict, *, health_column: str | None = None):
    audit = _audit(audit_key)
    data = _clean(audit, payload.data)
    require_unique_subtask_names(json.loads(data.get("subtasks", "[]")))
    with get_db(write=True) as conn:
        _check_group(conn, audit_key, data.get("board_group", ""))
        require_available_check_name(conn, audit_key, data.get("check", ""), audit_column=_check_column(data), health_column=health_column)
        position = _front_position(conn, audit_key)
        cur = conn.execute(
            "INSERT INTO audit_items (audit_key, data_json, position, created_by, updated_by) VALUES (?, ?, ?, ?, ?)",
            (audit_key, json.dumps(data), position, _who(user), _who(user)),
        )
        _log(conn, cur.lastrowid, user, "created this check")
        _inherit_check(conn, audit_key, cur.lastrowid)
        _bump(conn)
        row = conn.execute("SELECT * FROM audit_items WHERE id = ?", (cur.lastrowid,)).fetchone()
    if "parent_key" not in audit:
        _push_later(audit, data.get("code", ""), data)
    return _out(row)


@router.patch("/{audit_key}/items/{item_id}", dependencies=[Depends(_public_audit)])
def update_field(audit_key: str, item_id: int, payload: FieldIn, user: dict = Depends(audit_route_editor)):
    audit = _audit(audit_key)
    field = payload.field
    value = _clean(audit, {field: payload.value})[field]
    with get_db(write=True) as conn:
        if field == "board_group":
            _check_group(conn, audit_key, value)
        item = live_item(conn, audit_key, item_id)
        before = _data(item)
        old = before.get(field, "")
        if field in COLLECTION_FIELDS and payload.previous_value is not None:
            previous = _valid_extra(field, payload.previous_value)
            value = _merge_collection(field, old, previous, value)
        if field == "subtasks":
            require_unique_subtask_names(json.loads(value), json.loads(old or "[]"))
        # Switching a check to a result also stamps when it was last checked.
        changes = {field: value}
        if field == "status":
            if before.get("board_group") and audit_key not in STORE_LIST_CHILDREN:  # Email / Wholesale store lists keep their items
                changes["board_group"] = ""
            if value != "open":
                changes["last_checked"] = conn.execute("SELECT date('now')").fetchone()[0]
        if field in {"check", "status", "board_group"}:
            after = {**before, **changes}
            column = _check_column(after)
            if column != _check_column(before) or name_key(after.get("check")) != name_key(before.get("check")):
                require_available_check_name(conn, audit_key, after.get("check", ""), audit_column=column, exclude_id=item_id)
        conn.execute(
            "UPDATE audit_items SET data_json = json_patch(data_json, ?), updated_by = ?, updated_at = datetime('now') WHERE id = ?",
            (json.dumps(changes), _who(user), item_id),
        )
        if field in {"status", "board_group"} and item["template_item_id"] is not None:
            conn.execute("UPDATE audit_items SET status_overridden = 1 WHERE id = ?", (item_id,))
        line = _change_line(audit, field, old, value)
        if line:
            _log(conn, item_id, user, line)
        if "parent_key" not in audit and any(before.get(key, "") != changed for key, changed in changes.items()):
            _inherit_changes(conn, item_id, before, changes, _who(user))
        _bump(conn)
        row = conn.execute("SELECT * FROM audit_items WHERE id = ?", (item_id,)).fetchone()
    if "parent_key" not in audit:
        _push_later(audit, before.get("code", ""), {field: value})
    return _out(row)


@router.get("/{audit_key}/items/{item_id}/activity", dependencies=[Depends(_public_audit)])
def item_activity(audit_key: str, item_id: int, user: dict = Depends(audit_route_user)):
    _audit(audit_key)
    with get_db() as conn:
        live_item(conn, audit_key, item_id)
        rows = conn.execute(
            "SELECT id, body, actor, created_at FROM audit_item_activity WHERE item_id = ? ORDER BY id DESC LIMIT 100", (item_id,)
        ).fetchall()
    return {"entries": [dict(r) for r in rows]}


@router.delete("/{audit_key}/items/{item_id}", dependencies=[Depends(_public_audit)])
def delete_item(audit_key: str, item_id: int, user: dict = Depends(audit_route_editor)):
    _audit(audit_key)
    with get_db(write=True) as conn:
        row = live_item(conn, audit_key, item_id)
        conn.execute("UPDATE audit_items SET deleted_at = datetime('now'), updated_by = ? WHERE id = ?", (_who(user), item_id))
        _bump(conn)
    _record_deleted_check(audit_key, row, user)
    return {"ok": True}


def _record_deleted_check(audit_key: str, row, user: dict) -> None:
    label = _audit(audit_key)["label"]
    item_id, data = row["id"], _data(row)
    from routes.recycle_bin import record_deletion
    record_deletion(user, "audit_row", f"{audit_key}:{item_id}",
                    f"{label} row {data.get('code') or item_id}",
                    {"audit_key": audit_key, "item_id": item_id, "data": data}, f"Audit › {label}")


@router.delete("/{audit_key}/board-columns/{column_key}", dependencies=[Depends(_public_audit)])
def delete_audit_board_column(audit_key: str, column_key: str, user: dict = Depends(audit_route_editor)):
    return delete_board_column(audit_key, column_key, user)


def delete_board_column(audit_key: str, column_key: str, user: dict, *, native_column_key: str = "") -> dict:
    """Remove the checks in this board's column, keeping child-only changes within their scope."""
    audit = _audit(audit_key)
    is_group = column_key not in STATUSES
    if is_group:
        _valid_extra("board_group", column_key)
        if not column_key:
            raise HTTPException(422, "Unknown audit board group")
    with get_db(write=True) as conn:
        if is_group:
            _check_group(conn, audit_key, column_key)
        rows = conn.execute("SELECT item.* " + _visible_items() + """
            AND COALESCE(NULLIF(json_extract(item.data_json, '$.board_group'), ''),
                         NULLIF(json_extract(item.data_json, '$.status'), ''), 'open') = ?""", (audit_key, column_key)).fetchall()
        conn.executemany("UPDATE audit_items SET deleted_at = datetime('now'), updated_by = ? WHERE id = ?",
                         [(_who(user), row["id"]) for row in rows])
        if is_group and conn.execute("UPDATE audit_board_groups SET archived_at = datetime('now') WHERE id = ? AND audit_key = ?",
                                     (int(column_key.removeprefix("group-")), audit_key)).rowcount:
            # Checks that belong to the child remain available under their own statuses.
            conn.execute("UPDATE audit_items SET data_json = json_remove(data_json, '$.board_group') WHERE json_extract(data_json, '$.board_group') = ?", (column_key,))
        if "parent_key" in audit:
            conn.execute("""INSERT INTO audit_hidden_board_columns (audit_key, column_key, native_column_key) VALUES (?, ?, ?)
                ON CONFLICT(audit_key, column_key) DO UPDATE SET native_column_key =
                    CASE WHEN excluded.native_column_key = '' THEN native_column_key ELSE excluded.native_column_key END""",
                (audit_key, column_key, native_column_key))
        _bump(conn)
    for row in rows:
        _record_deleted_check(audit_key, row, user)
    return {"deleted": len(rows)}


def can_restore(entity_type: str, payload) -> bool:
    return (entity_type == "audit_row" and isinstance(payload, dict)
            and payload.get("audit_key") in AUDITS and isinstance(payload.get("item_id"), int))


def restore_deleted(entity_type: str, payload: dict, *, bin_id: int, restored_by: str | None) -> dict:
    """Undelete the row and mark the bin entry restored in ONE transaction."""
    with get_db(write=True) as conn:
        parent = conn.execute("""SELECT template.deleted_at FROM audit_items item
            JOIN audit_items template ON template.id = item.template_item_id
            WHERE item.id = ? AND item.audit_key = ?""", (payload["item_id"], payload["audit_key"])).fetchone()
        if parent and parent["deleted_at"]:
            raise HTTPException(409, "Restore the check in Audit Template first.")
        if not conn.execute("UPDATE recycle_bin SET restored_at = datetime('now'), restored_by = ? WHERE id = ? AND restored_at IS NULL",
                            (restored_by, bin_id)).rowcount:
            raise HTTPException(409, "Already restored. Refresh the bin to see its current status.")
        if not conn.execute("UPDATE audit_items SET deleted_at = NULL, updated_by = ?, updated_at = datetime('now') WHERE id = ? AND audit_key = ? AND deleted_at IS NOT NULL",
                            (restored_by, payload["item_id"], payload["audit_key"])).rowcount:
            raise HTTPException(409, "That audit row is not deleted any more; nothing was changed.")
        _inherit_check(conn, payload["audit_key"], payload["item_id"])
        _bump(conn)
    return {"audit": payload["audit_key"], "item_id": payload["item_id"]}


# ---------------------------------------------------------------- sheet sync
def _ensure_sync_log(conn) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS audit_sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, audit_key TEXT NOT NULL, ok INTEGER NOT NULL,
        read_rows INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0,
        unchanged INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, message TEXT,
        sheet_url TEXT, tab TEXT, actor TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))""")


def _norm(text: str) -> str:
    return "".join(ch for ch in text.lower() if ch.isalnum())


def belongs(audit: dict, code: str) -> bool:
    prefix = audit.get("code_prefix")
    return not prefix or str(code or "").strip().upper().startswith(prefix.upper())


def map_sheet_rows(audit: dict, headers: list[str], rows: list[dict]) -> tuple[list[dict], int]:
    """Sheet rows -> audit field dicts, matched by column label or key. Rows without an ID, or with
    another audit's ID (not this audit's code_prefix), are skipped."""
    names = {}
    for f in audit["fields"]:
        names[_norm(f["label"])] = f["key"]
        names[_norm(f["key"])] = f["key"]
    column = {h: names[_norm(h)] for h in headers if _norm(h) in names}
    out, skipped = [], 0
    for row in rows:
        data = {key: str(row.get(h) or "").strip() for h, key in column.items()}
        if not data.get("code") or not belongs(audit, data["code"]):
            skipped += 1
            continue
        out.append(data)
    return out, skipped


def apply_sync(conn, audit_key: str, mapped: list[dict], who: str) -> dict:
    """Upsert by ID. Only sheet columns are written, so team fields stay as they are."""
    existing = {}
    for r in conn.execute("SELECT id, data_json FROM audit_items WHERE audit_key = ? AND deleted_at IS NULL", (audit_key,)):
        data = json.loads(r["data_json"] or "{}")
        existing[str(data.get("code") or "").strip().upper()] = (r["id"], data)
    deleted_codes = {str(_data(row).get("code") or "").strip().upper() for row in conn.execute(
        "SELECT data_json FROM audit_items WHERE audit_key = ? AND deleted_at IS NOT NULL", (audit_key,))}
    added = updated = unchanged = 0
    position = conn.execute("SELECT MAX(0, COALESCE(MAX(position) + 1, 0)) FROM audit_items WHERE audit_key = ?", (audit_key,)).fetchone()[0]
    for data in mapped:
        hit = existing.get(data["code"].upper())
        if not hit:
            if data["code"].upper() in deleted_codes:
                unchanged += 1
                continue
            item_id = conn.execute("INSERT INTO audit_items (audit_key, data_json, position, created_by, updated_by) VALUES (?, ?, ?, ?, ?)",
                                   (audit_key, json.dumps(data), position, who, who)).lastrowid
            _inherit_check(conn, audit_key, item_id)
            position += 1
            added += 1
            existing[data["code"].upper()] = (None, data)
            continue
        item_id, old = hit
        changed = {k: v for k, v in data.items() if str(old.get(k) or "") != v}
        if not changed or item_id is None:
            unchanged += 1
            continue
        conn.execute("UPDATE audit_items SET data_json = json_patch(data_json, ?), updated_by = ?, updated_at = datetime('now') WHERE id = ?",
                     (json.dumps(changed), who, item_id))
        if audit_key in AUDITS and "parent_key" not in AUDITS[audit_key]:
            _inherit_changes(conn, item_id, old, changed, who)
        updated += 1
    return {"added": added, "updated": updated, "unchanged": unchanged}


def _last_run(conn, audit_key: str):
    row = conn.execute("SELECT * FROM audit_sync_runs WHERE audit_key = ? ORDER BY id DESC LIMIT 1", (audit_key,)).fetchone()
    return dict(row) if row else None


@router.get("/{audit_key}/sync")
def sync_status(audit_key: str, user: dict = Depends(audit_route_user)):
    _sheet_audit(audit_key)
    with get_db(write=True) as conn:
        _ensure_sync_log(conn)
        stats = conn.execute("SELECT COUNT(*), MAX(updated_at) FROM audit_items WHERE audit_key = ? AND deleted_at IS NULL", (audit_key,)).fetchone()
        foreign = _foreign_codes(conn, audit_key)
        return {"last_run": _last_run(conn, audit_key), "db_rows": stats[0], "db_updated_at": stats[1], "revision": revision(conn),
                "foreign": {"count": len(foreign), "examples": foreign[:3]}}


def _foreign_codes(conn, audit_key: str) -> list[str]:
    """IDs of live checks that aren't this audit's (e.g. TSEO-… pulled in from the SEO tab)."""
    audit = _audit(audit_key)
    if not audit.get("code_prefix"):
        return []
    codes = [str(json.loads(r[0] or "{}").get("code") or "") for r in conn.execute(
        "SELECT data_json FROM audit_items WHERE audit_key = ? AND deleted_at IS NULL ORDER BY position, id", (audit_key,))]
    return [c for c in codes if c and not belongs(audit, c)]


@router.post("/{audit_key}/remove-foreign")
def remove_foreign(audit_key: str, user: dict = Depends(audit_route_editor)):
    """Soft-deletes the checks that belong to another audit (they can be restored from the database)."""
    audit = _sheet_audit(audit_key)
    with get_db(write=True) as conn:
        rows = conn.execute("SELECT id, data_json FROM audit_items WHERE audit_key = ? AND deleted_at IS NULL", (audit_key,)).fetchall()
        ids = [r["id"] for r in rows if (code := str(json.loads(r["data_json"] or "{}").get("code") or "")) and not belongs(audit, code)]
        for item_id in ids:
            conn.execute("UPDATE audit_items SET deleted_at = datetime('now'), updated_by = ? WHERE id = ?", (_who(user), item_id))
        if ids:
            _bump(conn)
        return {"removed": len(ids)}


def _sheet_audit(audit_key: str) -> dict:
    audit = _audit(audit_key)
    if "parent_key" in audit:
        raise HTTPException(404, "Manage the Google Sheet in Audit Template")
    if audit.get("sheet") is False:
        raise HTTPException(404, f"{audit['label']} has no Google Sheet")
    return audit


def run_sync(audit_key: str, who: str) -> dict:
    """Sheet -> DB. Used by "Sync now" and the 4-hourly background loop."""
    from services.dashboard_sheet_connections import load_default_connection_tabs
    audit = _sheet_audit(audit_key)
    try:
        loaded = load_default_connection_tabs("audit")
    except Exception as exc:  # Sheets API down / no access: record it, keep the DB as is
        loaded, error = None, str(exc) or "Could not read the Google Sheet"
    else:
        error = "" if loaded["dynamic_tabs"] else ("Connect a Google Sheet first" if not loaded["connections"] else "The selected tab has no rows")
    tab = loaded["dynamic_tabs"][0] if loaded and loaded["dynamic_tabs"] else None
    with get_db(write=True) as conn:
        _ensure_sync_log(conn)
        if error or not tab:
            conn.execute("INSERT INTO audit_sync_runs (audit_key, ok, message, actor) VALUES (?, 0, ?, ?)", (audit_key, error[:500], who))
            raise ValueError(error)
        mapped, skipped = map_sheet_rows(audit, tab.get("headers") or [], tab.get("rows") or [])
        if not mapped:
            # A tab of another audit: say so instead of syncing nothing (or the wrong rows).
            error = (f"“{tab.get('label') or 'This tab'}” has no {audit['label']} checks (IDs starting {audit.get('code_prefix', '')}). "
                     f"Pick the {audit['label']} tab in the connection.")
            conn.execute("INSERT INTO audit_sync_runs (audit_key, ok, message, sheet_url, tab, actor) VALUES (?, 0, ?, ?, ?, ?)",
                         (audit_key, error[:500], tab.get("sheet_url"), tab.get("label"), who))
            raise ValueError(error)
        counts = apply_sync(conn, audit_key, mapped, who)
        if counts["added"] or counts["updated"]:
            _bump(conn)
        conn.execute(
            "INSERT INTO audit_sync_runs (audit_key, ok, read_rows, added, updated, unchanged, skipped, message, sheet_url, tab, actor) "
            "VALUES (?, 1, ?, ?, ?, ?, ?, '', ?, ?, ?)",
            (audit_key, len(tab.get("rows") or []), counts["added"], counts["updated"], counts["unchanged"], skipped,
             tab.get("sheet_url"), tab.get("label"), who))
        return {"last_run": _last_run(conn, audit_key)}


@router.post("/{audit_key}/sync")
def sync_now(audit_key: str, user: dict = Depends(audit_route_editor)):
    try:
        return run_sync(audit_key, _who(user))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


# ------------------------------------------------- dashboard -> sheet (write-back)
def _sheet_target() -> tuple[str, str] | None:
    from services.dashboard_sheet_connections import list_connections
    conns = list_connections("audit")
    conn = next((c for c in conns if c["is_default"]), conns[0] if conns else None)
    tab = next((t["title"] for t in (conn or {}).get("tabs", []) if t.get("enabled", True)), None)
    return (conn["spreadsheet_id"], tab) if conn and tab else None


def _col(n: int) -> str:
    out = ""
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def push_to_sheet(audit: dict, code: str, changes: dict) -> None:
    """Write sheet columns of one check back to its row (by ID); a new ID is appended.
    Runs in a thread: a slow or failing Sheets API never blocks the edit."""
    from services.sheets import append_sheet_rows, read_sheet, write_sheet
    target = _sheet_target()
    if not target or not code:
        return
    sid, tab = target
    try:
        grid = read_sheet(sid, f"'{tab}'!A1:Z")
        headers = [str(h).strip() for h in (grid[0] if grid else [])]
        key_of = {}
        for f in audit["fields"]:
            key_of[_norm(f["label"])] = f["key"]
            key_of[_norm(f["key"])] = f["key"]
        index = {key_of[_norm(h)]: i for i, h in enumerate(headers) if _norm(h) in key_of}
        if "code" not in index:
            return
        # Only write into this audit's own tab: it must already hold this audit's IDs.
        if not belongs(audit, code) or not any(len(r) > index["code"] and belongs(audit, str(r[index["code"]])) for r in grid[1:]):
            print(f"[Audit sheet push] {code}: connected tab “{tab}” isn't the {audit['label']} tab; not written")
            return
        row = next((n for n, r in enumerate(grid[1:], start=2)
                    if len(r) > index["code"] and str(r[index["code"]]).strip().upper() == code.upper()), None)
        if row is None:
            line = [""] * (max(index.values()) + 1)
            for k, i in index.items():
                line[i] = changes.get(k, "")
            append_sheet_rows(sid, f"'{tab}'!A1", [line], value_input_option="RAW")
            return
        for k, v in changes.items():
            if k in index:
                write_sheet(sid, f"'{tab}'!{_col(index[k] + 1)}{row}", [[v]], value_input_option="RAW")
    except Exception as exc:  # next 4-hourly pull shows the sheet's value again
        print(f"[Audit sheet push] {code}: {exc}")


def _push_later(audit: dict, code: str, changes: dict) -> None:
    import threading
    if audit.get("sheet") is False:
        return  # a template without a Google Sheet (Master Template) never writes back
    sheet_keys = {f["key"] for f in audit["fields"]}
    changes = {k: v for k, v in changes.items() if k in sheet_keys}
    if changes:
        threading.Thread(target=push_to_sheet, args=(audit, code, changes), daemon=True).start()


if __name__ == "__main__":
    import sqlite3
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE audit_items (id INTEGER PRIMARY KEY, audit_key TEXT, data_json TEXT, position REAL, created_by TEXT, updated_by TEXT)")
    conn.execute("CREATE TABLE audit_versions (id INTEGER PRIMARY KEY, revision INTEGER)")
    conn.execute("INSERT INTO audit_versions VALUES (1, 0)")
    _seed(conn); _seed(conn)  # second call must not duplicate
    n = conn.execute("SELECT COUNT(*) FROM audit_items").fetchone()[0]
    assert n == 52, n
    assert revision(conn) == 1
    audit = AUDITS["merchant_center"]
    assert _clean(audit, {"tags": '["GMC", "gmc", " Feed "]'})["tags"] == '["GMC", "Feed"]'
    assert json.loads(_clean(audit, {"subtasks": '[{"id": "s1", "text": " Check feed ", "done": 1}]'})["subtasks"]) == [{"id": "s1", "text": "Check feed", "done": True}]
    assert _clean(audit, {"status": "passed", "next_check": "2026-11-01"}) == {"status": "passed", "next_check": "2026-11-01"}
    assert _change_line(audit, "status", "", "passed") == "changed status from Not checked to Passed"
    assert _change_line(audit, "priority", "High", "High") is None
    assert _change_line(audit, "owner", "", "Anand") == "set the owner to Anand"
    assert _change_line(audit, "subtasks", "[]", '[{"id": "a", "text": "x", "done": true}]') == "updated subtasks (1/1 done)"
    for bad in ({"tags": "nope"}, {"tags": '[""]'}, {"subtasks": '[{"text": "x"}]'}, {"other": "x"},
                {"status": "done"}, {"next_check": "11/01/2026"}):
        try:
            _clean(audit, bad)
        except HTTPException:
            continue
        raise AssertionError(bad)
    print("ok")

    # Sheet sync: matched by label, upsert by ID, team fields untouched.
    from sqlite3 import Row
    conn.row_factory = Row
    conn.execute("ALTER TABLE audit_items ADD COLUMN deleted_at TEXT")
    conn.execute("ALTER TABLE audit_items ADD COLUMN updated_at TEXT")
    conn.execute("INSERT INTO audit_items (audit_key, data_json, position) VALUES ('t', ?, 0)", (json.dumps({"code": "MC-901", "check": "old", "status": "passed", "owner": "Ada"}),))
    mapped, skipped = map_sheet_rows(AUDITS["merchant_center"], ["ID", "Error / What to Check", "Note"],
                                     [{"ID": "mc-901", "Error / What to Check": "new"}, {"ID": "MC-902", "Error / What to Check": "b"}, {"ID": ""}])
    assert skipped == 1 and mapped[0] == {"code": "mc-901", "check": "new"}
    assert apply_sync(conn, "t", mapped, "me") == {"added": 1, "updated": 1, "unchanged": 0}
    kept = json.loads(conn.execute("SELECT data_json FROM audit_items WHERE audit_key = 't' ORDER BY id").fetchone()[0])
    assert kept["check"] == "new" and kept["status"] == "passed" and kept["owner"] == "Ada", kept
    assert apply_sync(conn, "t", mapped, "me") == {"added": 0, "updated": 0, "unchanged": 2}
    assert _col(1) == "A" and _col(8) == "H" and _col(27) == "AA"
    # Another audit's rows are never synced in.
    only, skip = map_sheet_rows(AUDITS["merchant_center"], ["ID"], [{"ID": "MC-090"}, {"ID": "TSEO-001"}])
    assert [r["code"] for r in only] == ["MC-090"] and skip == 1
    print("sync ok")
