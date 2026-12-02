"""
Task Tracker — schema definition and migration.

Owns every ``task_*`` table plus ``employee_workload_cache`` in app.db.

Two structural facts about this codebase drive the design here:

1. Users live in **hitl.db** (``users_data`` view over ``users``), while all
   application data lives in **app.db**.  The two databases are deliberately
   never ATTACHed to each other (see database.py) to avoid write-lock
   contention, so a cross-database FOREIGN KEY is impossible.  Every
   user reference below is therefore a plain INTEGER, and names/roles are
   resolved through ``services.task_directory`` which reads hitl.db.

2. app.db also carries a legacy ``users`` table that has drifted out of sync
   with hitl.db (different row count, different roles).  Nothing here joins
   against it — doing so would authorise people with stale roles.

Migration style follows the rest of the repo: idempotent
``CREATE TABLE IF NOT EXISTS`` plus a ``PRAGMA table_info`` guard for columns
added after a table already shipped.
"""
from __future__ import annotations

import sqlite3
import sys
from datetime import datetime, timedelta

from database import get_db

# ── Vocabulary (manager's doc §2) ────────────────────────────────────────────

STATUSES = (
    "Not Started",
    "Work in Progress",
    "Blocked",
    "Needs Approval",
    "Complete",
    "Approved",
    "Error",
)

PRIORITIES = ("Low", "Medium", "High", "Urgent")

# §13 — data accuracy states.  A task whose source data could not be validated
# must never be silently presented as trustworthy.
SYNC_STATUSES = ("Synced", "Syncing", "Sync Failed", "Data Validation Failed")

# §3 — accepted proof kinds.
EVIDENCE_KINDS = ("screenshot", "video", "document", "sheet", "shopify", "other")

# Evidence is captured in two different moments in the lifecycle and the
# distinction matters for §4: completion proof must not be satisfied by a
# screenshot that was uploaded to explain a blocker.
EVIDENCE_CONTEXTS = ("blocked", "completion", "general")


_SCHEMA = """
-- ── Task Tracker Engine ──────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS task_templates (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    name               TEXT NOT NULL UNIQUE,
    description        TEXT,
    department_id      INTEGER REFERENCES departments(id),
    default_status     TEXT NOT NULL DEFAULT 'Not Started',
    default_priority   TEXT NOT NULL DEFAULT 'Medium',
    due_days_offset    INTEGER NOT NULL DEFAULT 1,
    requires_approval  INTEGER NOT NULL DEFAULT 1,
    requires_evidence  INTEGER NOT NULL DEFAULT 0,
    min_evidence_count INTEGER NOT NULL DEFAULT 0,
    escalation_user_id INTEGER,
    tag_process        TEXT,
    tag_store          TEXT,
    tag_channel        TEXT,
    tag_system         TEXT,
    tag_role           TEXT,
    is_active          INTEGER NOT NULL DEFAULT 1,
    created_by         INTEGER,
    created_at         TEXT NOT NULL,
    updated_at         TEXT
);

CREATE TABLE IF NOT EXISTS task_template_checklists (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id    INTEGER NOT NULL REFERENCES task_templates(id) ON DELETE CASCADE,
    label          TEXT NOT NULL,
    is_mandatory   INTEGER NOT NULL DEFAULT 1,
    requires_proof INTEGER NOT NULL DEFAULT 0,
    sort_order     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tpl_checklist_tpl
    ON task_template_checklists(template_id);

CREATE TABLE IF NOT EXISTS tasks (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    display_id          TEXT UNIQUE,
    title               TEXT NOT NULL,
    description         TEXT,
    template_id         INTEGER REFERENCES task_templates(id),

    -- SOP snapshot.  Written by the SOP engine at run time and then frozen:
    -- a run executed under v3.1 must still read as v3.1 after v3.2 ships.
    sop_id              TEXT,
    sop_version         TEXT,
    sop_run_id          INTEGER,

    -- Ownership.  INTEGER without FK — users live in hitl.db.
    assignee_id         INTEGER,
    created_by          INTEGER NOT NULL,
    escalation_owner_id INTEGER,
    department_id       INTEGER REFERENCES departments(id),

    -- Lifecycle (§2)
    status              TEXT NOT NULL DEFAULT 'Not Started',
    priority            TEXT NOT NULL DEFAULT 'Medium',
    due_date            TEXT,
    started_at          TEXT,
    submitted_at        TEXT,
    completed_at        TEXT,
    approved_at         TEXT,
    approved_by         INTEGER,

    -- Tags (§18) — flat columns rather than a JSON blob so the filter
    -- endpoint can use indexes instead of scanning and parsing every row.
    tag_process         TEXT,
    tag_store           TEXT,
    tag_channel         TEXT,
    tag_system          TEXT,
    tag_role            TEXT,

    -- Data accuracy (§13)
    source_system       TEXT,
    source_record_id    TEXT,
    last_sync_time      TEXT,
    sync_status         TEXT NOT NULL DEFAULT 'Synced',
    validation_status   TEXT NOT NULL DEFAULT 'Passed',
    validation_message  TEXT,

    employee_notes      TEXT,
    manager_notes       TEXT,

    version             INTEGER NOT NULL DEFAULT 1,
    is_archived         INTEGER NOT NULL DEFAULT 0,
    created_at          TEXT NOT NULL,
    updated_at          TEXT,

    CHECK (status IN ('Not Started','Work in Progress','Blocked',
                      'Needs Approval','Complete','Approved','Error')),
    CHECK (priority IN ('Low','Medium','High','Urgent')),
    CHECK (sync_status IN ('Synced','Syncing','Sync Failed','Data Validation Failed'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status ON tasks(assignee_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_due_status      ON tasks(due_date, status);
CREATE INDEX IF NOT EXISTS idx_tasks_dept_status     ON tasks(department_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_status_open     ON tasks(status) WHERE is_archived = 0;
CREATE INDEX IF NOT EXISTS idx_tasks_sop_run         ON tasks(sop_run_id);
CREATE INDEX IF NOT EXISTS idx_tasks_tag_store       ON tasks(tag_store);
CREATE INDEX IF NOT EXISTS idx_tasks_tag_process     ON tasks(tag_process);
CREATE INDEX IF NOT EXISTS idx_tasks_updated         ON tasks(updated_at);

CREATE TABLE IF NOT EXISTS task_checklists (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label          TEXT NOT NULL,
    is_mandatory   INTEGER NOT NULL DEFAULT 1,
    requires_proof INTEGER NOT NULL DEFAULT 0,
    is_completed   INTEGER NOT NULL DEFAULT 0,
    completed_by   INTEGER,
    completed_at   TEXT,
    evidence_id    INTEGER,
    sort_order     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_checklist_task ON task_checklists(task_id);

CREATE TABLE IF NOT EXISTS task_evidence (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id      INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    context      TEXT NOT NULL DEFAULT 'general',
    kind         TEXT NOT NULL,
    file_path    TEXT,
    external_url TEXT,
    filename     TEXT,
    mime_type    TEXT,
    file_size    INTEGER,
    caption      TEXT,
    uploaded_by  INTEGER NOT NULL,
    uploaded_at  TEXT NOT NULL,
    CHECK (kind IN ('screenshot','video','document','sheet','shopify','other')),
    CHECK (context IN ('blocked','completion','general')),
    CHECK (file_path IS NOT NULL OR external_url IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_evidence_task ON task_evidence(task_id, context);

CREATE TABLE IF NOT EXISTS task_escalations (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id             INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    blocked_by          INTEGER NOT NULL,
    blocked_at          TEXT NOT NULL,
    blocked_reason      TEXT NOT NULL,
    detailed_description TEXT NOT NULL,
    escalation_owner_id INTEGER,
    escalated_at        TEXT,
    resolution_status   TEXT NOT NULL DEFAULT 'Open',
    resolved_at         TEXT,
    resolved_by         INTEGER,
    resolution_notes    TEXT,
    CHECK (resolution_status IN ('Open','Resolved','Cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_escalation_open
    ON task_escalations(resolution_status, blocked_at);
CREATE INDEX IF NOT EXISTS idx_escalation_task ON task_escalations(task_id);

-- Module-local activity trail.  The central audit log is a separate,
-- admin-owned system; this table exists so the task popup can always show a
-- history even before that lands, and so a task never mutates unrecorded.
CREATE TABLE IF NOT EXISTS task_activity (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    user_id     INTEGER,
    user_name   TEXT,
    user_role   TEXT,
    action      TEXT NOT NULL,
    old_value   TEXT,
    new_value   TEXT,
    reason      TEXT,
    ip_address  TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_activity ON task_activity(task_id, created_at);

-- §15 — materialised workload numbers.  Always recomputable from `tasks`;
-- this is a read accelerator, never a source of truth.  Every read carries
-- computed_at so a stale row can be detected rather than trusted.
CREATE TABLE IF NOT EXISTS employee_workload_cache (
    user_id          INTEGER PRIMARY KEY,
    user_name        TEXT,
    department_id    INTEGER,
    department_name  TEXT,
    assigned_tasks   INTEGER NOT NULL DEFAULT 0,
    active_tasks     INTEGER NOT NULL DEFAULT 0,
    overdue_tasks    INTEGER NOT NULL DEFAULT 0,
    blocked_tasks    INTEGER NOT NULL DEFAULT 0,
    pending_approval INTEGER NOT NULL DEFAULT 0,
    due_today        INTEGER NOT NULL DEFAULT 0,
    due_this_week    INTEGER NOT NULL DEFAULT 0,
    load_score       REAL NOT NULL DEFAULT 0,
    is_overloaded    INTEGER NOT NULL DEFAULT 0,
    computed_at      TEXT NOT NULL
);
"""

# Columns added after the tables first shipped.  Same shape as the
# PRAGMA-guarded migrations already used elsewhere in the repo.
_ADDED_COLUMNS: dict[str, list[tuple[str, str]]] = {
    "task_template_checklists": [
        ("template_id", "INTEGER"),
        ("label", "TEXT"),
        ("is_mandatory", "INTEGER NOT NULL DEFAULT 1"),
        ("requires_proof", "INTEGER NOT NULL DEFAULT 0"),
        ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
    ],
    "tasks": [
        ("display_id", "TEXT"),
        ("description", "TEXT"),
        ("template_id", "INTEGER"),
        ("sop_id", "TEXT"),
        ("sop_version", "TEXT"),
        ("sop_run_id", "INTEGER"),
        ("escalation_owner_id", "INTEGER"),
        ("department_id", "INTEGER"),
        ("started_at", "TEXT"),
        ("submitted_at", "TEXT"),
        ("completed_at", "TEXT"),
        ("approved_at", "TEXT"),
        ("approved_by", "INTEGER"),
        ("tag_process", "TEXT"),
        ("tag_store", "TEXT"),
        ("tag_channel", "TEXT"),
        ("tag_system", "TEXT"),
        ("tag_role", "TEXT"),
        ("source_system", "TEXT"),
        ("source_record_id", "TEXT"),
        ("last_sync_time", "TEXT"),
        ("sync_status", "TEXT NOT NULL DEFAULT 'Synced'"),
        ("validation_status", "TEXT NOT NULL DEFAULT 'Passed'"),
        ("validation_message", "TEXT"),
        ("employee_notes", "TEXT"),
        ("manager_notes", "TEXT"),
        ("version", "INTEGER NOT NULL DEFAULT 1"),
        ("is_archived", "INTEGER NOT NULL DEFAULT 0"),
        ("updated_at", "TEXT"),
    ],
    "task_templates": [
        ("description", "TEXT"),
        ("department_id", "INTEGER"),
        ("default_status", "TEXT NOT NULL DEFAULT 'Not Started'"),
        ("default_priority", "TEXT NOT NULL DEFAULT 'Medium'"),
        ("due_days_offset", "INTEGER NOT NULL DEFAULT 1"),
        ("requires_approval", "INTEGER NOT NULL DEFAULT 1"),
        ("requires_evidence", "INTEGER NOT NULL DEFAULT 0"),
        ("min_evidence_count", "INTEGER NOT NULL DEFAULT 0"),
        ("escalation_user_id", "INTEGER"),
        ("tag_process", "TEXT"),
        ("tag_store", "TEXT"),
        ("tag_channel", "TEXT"),
        ("tag_system", "TEXT"),
        ("tag_role", "TEXT"),
        ("is_active", "INTEGER NOT NULL DEFAULT 1"),
        ("created_by", "INTEGER"),
        ("updated_at", "TEXT"),
    ],
}
def _apply_column_migrations(conn: sqlite3.Connection) -> None:
    for table, columns in _ADDED_COLUMNS.items():
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
        if not existing:
            continue  # table not created yet in this connection — nothing to patch
        for name, ddl in columns:
            if name not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")


def ensure_task_tracker_schema(conn: sqlite3.Connection | None = None) -> None:
    """Create every task tracker table.  Idempotent, safe on every boot."""
    if conn is not None:
        _apply_column_migrations(conn)
        conn.executescript(_SCHEMA)
        _apply_column_migrations(conn)
        return
    with get_db() as own:
        _apply_column_migrations(own)
        own.executescript(_SCHEMA)
        _apply_column_migrations(own)


# ── Seed templates ───────────────────────────────────────────────────────────

# Seeded from work the stores actually run, not invented examples.  Each one
# carries the checklist that makes its completion verifiable.
_SEED_TEMPLATES: list[dict] = [
    {
        "name": "Shopify Product Update",
        "description": "Update pricing, tags or status for a style across a store.",
        "department": "Products",
        "due_days_offset": 1,
        "requires_approval": 1,
        "requires_evidence": 1,
        "min_evidence_count": 1,
        "tags": {"process": "Product Update", "system": "Shopify", "role": "Product Manager"},
        "checklist": [
            ("Source data checked against sheet", 1, 0),
            ("Style number verified on Shopify admin", 1, 0),
            ("Change applied in Shopify", 1, 1),
            ("Screenshot of updated product attached", 1, 1),
            ("Internal note added", 0, 0),
        ],
    },
    {
        "name": "Listing Error Fix",
        "description": "Resolve a listing error flagged by the product error dashboard.",
        "department": "Listing",
        "due_days_offset": 2,
        "requires_approval": 1,
        "requires_evidence": 1,
        "min_evidence_count": 1,
        "tags": {"process": "Listing Fix", "system": "Shopify", "role": "Listing Specialist"},
        "checklist": [
            ("Error reproduced and root cause identified", 1, 0),
            ("Fix applied to listing", 1, 1),
            ("Listing re-checked on storefront", 1, 1),
            ("Error dashboard shows cleared", 1, 0),
        ],
    },
    {
        "name": "Inventory Mismatch Audit",
        "description": "Reconcile a warehouse vs Shopify inventory mismatch.",
        "department": "ShipStation",
        "due_days_offset": 3,
        "requires_approval": 1,
        "requires_evidence": 1,
        "min_evidence_count": 2,
        "tags": {"process": "Inventory Audit", "system": "Shopify", "role": "Warehouse"},
        "checklist": [
            ("Physical count recorded", 1, 1),
            ("Shopify quantity compared", 1, 0),
            ("Adjustment pushed to Shopify", 1, 1),
            ("Reconciliation sheet updated", 1, 1),
        ],
    },
]


def seed_default_templates() -> None:
    """Insert the starter templates if they are missing.  Idempotent.

    An existing template is left completely untouched — a manager may have
    edited its checklist and a redeploy must not overwrite that.
    """
    now = datetime.now().isoformat(timespec="seconds")
    with get_db() as conn:
        ensure_task_tracker_schema(conn)
        departments = {
            row["name"]: row["id"] for row in conn.execute("SELECT id, name FROM departments")
        }
        for spec in _SEED_TEMPLATES:
            existing = conn.execute(
                "SELECT id FROM task_templates WHERE name = ?", (spec["name"],)
            ).fetchone()
            if existing:
                continue
            tags = spec.get("tags", {})
            cur = conn.execute(
                "INSERT INTO task_templates"
                " (name, description, department_id, default_status, default_priority,"
                "  due_days_offset, requires_approval, requires_evidence, min_evidence_count,"
                "  tag_process, tag_store, tag_channel, tag_system, tag_role,"
                "  is_active, created_at)"
                " VALUES (?,?,?,'Not Started','Medium',?,?,?,?,?,?,?,?,?,1,?)",
                (
                    spec["name"],
                    spec["description"],
                    departments.get(spec["department"]),
                    spec["due_days_offset"],
                    spec["requires_approval"],
                    spec["requires_evidence"],
                    spec["min_evidence_count"],
                    tags.get("process"),
                    tags.get("store"),
                    tags.get("channel"),
                    tags.get("system"),
                    tags.get("role"),
                    now,
                ),
            )
            template_id = cur.lastrowid
            conn.executemany(
                "INSERT INTO task_template_checklists"
                " (template_id, label, is_mandatory, requires_proof, sort_order)"
                " VALUES (?,?,?,?,?)",
                [
                    (template_id, label, mandatory, proof, order)
                    for order, (label, mandatory, proof) in enumerate(spec["checklist"])
                ],
            )


def init_task_tracker() -> None:
    """Entry point called once at application startup.

    Deliberately does **not** seed sample tasks — those are demo data and are
    created only by running this module directly.  Anything that runs on every
    boot ends up in production.
    """
    ensure_task_tracker_schema()
    seed_default_templates()


# ── Sample tasks (demo data, opt-in) ────────────────────────────────────────

# Every row is tagged with this source so the seed can recognise its own work
# and never duplicate it, and so real tasks are never mistaken for demo data.
SAMPLE_SOURCE = "sample_seed"

# 14 tasks drawn from what the stores actually do, spread across every column so
# the board shows each lifecycle state at once.  `checks` is (done, total) and
# drives how far through its checklist each task is.
_SAMPLE_TASKS: list[dict] = [
    # ── Not Started ──────────────────────────────────────────────────
    {"title": "TDO #5120 — markdown 4 clearance gowns before Friday push",
     "template": "Shopify Product Update", "status": "Not Started", "priority": "High",
     "store": "TDO", "dept": "Products", "due_in": 2, "checks": (0, 5)},
    {"title": "KOS — 12 new arrivals missing size charts",
     "template": "Listing Error Fix", "status": "Not Started", "priority": "Medium",
     "store": "KOS", "dept": "Listing", "due_in": 4, "checks": (0, 4)},
    {"title": "WDO — reconcile warehouse count for style 8821",
     "template": "Inventory Mismatch Audit", "status": "Not Started", "priority": "Low",
     "store": "WDO", "dept": "ShipStation", "due_in": 6, "checks": (0, 4)},

    # ── Work in Progress ─────────────────────────────────────────────
    {"title": "IM — rewrite 8 product descriptions flagged as thin content",
     "template": None, "status": "Work in Progress", "priority": "Medium",
     "store": "IM", "dept": "Content", "due_in": 3, "checks": (2, 4),
     "custom_checks": [("Pull the flagged URL list", 1, 0),
                       ("Rewrite copy for each URL", 1, 0),
                       ("Push to Shopify", 1, 1),
                       ("Re-run the SEO audit", 0, 0)]},
    {"title": "TDO #4471 — price update to 89.00 across all variants",
     "template": "Shopify Product Update", "status": "Work in Progress", "priority": "Urgent",
     "store": "TDO", "dept": "Products", "due_in": 1, "checks": (3, 5)},
    {"title": "KOS — fix 6 broken image links on the bridal collection",
     "template": "Listing Error Fix", "status": "Work in Progress", "priority": "High",
     "store": "KOS", "dept": "Listing", "due_in": -1, "checks": (1, 4)},

    # ── Blocked (with escalation + proof) ────────────────────────────
    {"title": "WDO — bulk price push stalled on Shopify rate limits",
     "template": "Shopify Product Update", "status": "Blocked", "priority": "Urgent",
     "store": "WDO", "dept": "Products", "due_in": -3, "checks": (2, 5),
     "blocker": {"reason": "Shopify admin returning 429",
                 "description": "Retried the bulk price push three times; every save comes back rate limited.",
                 "proof": ("shopify", "https://admin.shopify.com/store/wdo/products/8821")}},
    {"title": "TDO — GA4 revenue export returning zero rows since Tuesday",
     "template": None, "status": "Blocked", "priority": "High",
     "store": "TDO", "dept": "SEO", "due_in": -6, "checks": (1, 3),
     "sync_status": "Sync Failed",
     "validation_message": "GA4 export returned no rows for the last 3 days",
     "custom_checks": [("Confirm the GA4 property id", 1, 0),
                       ("Re-run the export", 1, 1),
                       ("Compare against Shopify orders", 1, 1)],
     "blocker": {"reason": "GA4 API returning empty payload",
                 "description": "Export runs without error but every response has zero rows. Property id looks right.",
                 "proof": ("sheet", "https://docs.google.com/spreadsheets/d/1eK2MzS4OIKFabK1x-5R1eFpLya_mrVbubauOf6OUyN4")}},

    # ── Needs Approval (checklist fully done + proof) ────────────────
    {"title": "IM — 40 clearance items retagged for the weekend sale",
     "template": "Shopify Product Update", "status": "Needs Approval", "priority": "High",
     "store": "IM", "dept": "Products", "due_in": 1, "checks": (5, 5),
     "proof": ("shopify", "https://admin.shopify.com/store/im/products/7710")},
    {"title": "KOS — size chart errors cleared on 14 listings",
     "template": "Listing Error Fix", "status": "Needs Approval", "priority": "Medium",
     "store": "KOS", "dept": "Listing", "due_in": 2, "checks": (4, 4),
     "proof": ("shopify", "https://admin.shopify.com/store/kos/products/6420")},

    # ── Complete (awaiting sign-off) ─────────────────────────────────
    {"title": "WDO — August inventory mismatch audit closed out",
     "template": "Inventory Mismatch Audit", "status": "Complete", "priority": "Medium",
     "store": "WDO", "dept": "ShipStation", "due_in": -2, "checks": (4, 4),
     "proof": ("sheet", "https://docs.google.com/spreadsheets/d/1eK2MzS4OIKFabK1x-5R1eFpLya_mrVbubauOf6OUyN4")},
    {"title": "TDO — dead stock report shared with merchandising",
     "template": None, "status": "Complete", "priority": "Low",
     "store": "TDO", "dept": "Products", "due_in": -4, "checks": (2, 2),
     "custom_checks": [("Pull the dead stock list", 1, 0),
                       ("Share with merchandising", 1, 1)],
     "proof": ("sheet", "https://docs.google.com/spreadsheets/d/1eK2MzS4OIKFabK1x-5R1eFpLya_mrVbubauOf6OUyN4")},

    # ── Approved (finished) ──────────────────────────────────────────
    {"title": "TDO — July SOP run: weekly OOS sweep",
     "template": "Listing Error Fix", "status": "Approved", "priority": "Medium",
     "store": "TDO", "dept": "Listing", "due_in": -12, "checks": (4, 4),
     "sop": ("SOP-OOS-SWEEP", "3.1"),
     "proof": ("shopify", "https://admin.shopify.com/store/tdo/products/5001")},
    {"title": "KOS — vendor pricing sheet reconciled for Q3",
     "template": "Inventory Mismatch Audit", "status": "Approved", "priority": "Low",
     "store": "KOS", "dept": "ShipStation", "due_in": -15, "checks": (4, 4),
     "proof": ("sheet", "https://docs.google.com/spreadsheets/d/1eK2MzS4OIKFabK1x-5R1eFpLya_mrVbubauOf6OUyN4")},
]


def seed_sample_tasks(force: bool = False) -> dict:
    """Insert demo tasks across every lifecycle column.

    Idempotent: if sample tasks already exist it does nothing unless ``force``,
    which clears the previous sample set first.  Real tasks are never touched —
    only rows carrying ``source_system = 'sample_seed'``.
    """
    from services import task_directory

    with get_db() as conn:
        ensure_task_tracker_schema(conn)

        existing = conn.execute(
            "SELECT COUNT(*) AS n FROM tasks WHERE source_system = ?", (SAMPLE_SOURCE,)
        ).fetchone()["n"]
        if existing and not force:
            return {"created": 0, "skipped": existing, "reason": "sample tasks already present"}
        if existing and force:
            # ON DELETE CASCADE clears the checklists, evidence and escalations.
            conn.execute("DELETE FROM tasks WHERE source_system = ?", (SAMPLE_SOURCE,))

        departments = {name: dept_id for dept_id, name in
                       ((d_id, d_name) for d_id, d_name in
                        conn.execute("SELECT id, name FROM departments"))}
        templates = {
            row["name"]: dict(row)
            for row in conn.execute("SELECT * FROM task_templates WHERE is_active = 1")
        }

        # Spread the work over whoever actually has an account, so the board
        # shows real names and the workload numbers mean something.
        people = [u for u in task_directory.list_users(active_only=True)]
        if not people:
            return {"created": 0, "skipped": 0, "reason": "no active users to assign to"}
        employees = [u for u in people if u["role"] == "employee"] or people
        managers = [u for u in people if u["role"] in ("manager", "admin")] or people
        creator = managers[0]["id"]

        now = datetime.now()
        created = 0

        for index, spec in enumerate(_SAMPLE_TASKS):
            assignee = employees[index % len(employees)]
            escalation_owner = managers[index % len(managers)]
            template = templates.get(spec["template"]) if spec["template"] else None
            due = (now + timedelta(days=spec["due_in"])).date().isoformat()
            stamped = (now - timedelta(days=max(0, -spec["due_in"]) + 1)).isoformat(timespec="seconds")

            display_id = f"TSK-{conn.execute('SELECT COALESCE(MAX(id),0)+1 AS n FROM tasks').fetchone()['n']:06d}"
            sop_id, sop_version = spec.get("sop", (None, None))
            status = spec["status"]

            cur = conn.execute(
                "INSERT INTO tasks"
                " (display_id, title, description, template_id, sop_id, sop_version,"
                "  assignee_id, created_by, escalation_owner_id, department_id,"
                "  status, priority, due_date, started_at, submitted_at, completed_at,"
                "  approved_at, approved_by, tag_store, tag_process, tag_system,"
                "  source_system, source_record_id, last_sync_time, sync_status,"
                "  validation_status, validation_message, created_at, updated_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    display_id, spec["title"], spec.get("description"),
                    template["id"] if template else None,
                    sop_id, sop_version,
                    assignee["id"], creator, escalation_owner["id"],
                    departments.get(spec["dept"]),
                    status, spec["priority"], due,
                    stamped if status != "Not Started" else None,
                    stamped if status in ("Needs Approval", "Complete", "Approved") else None,
                    stamped if status in ("Complete", "Approved") else None,
                    stamped if status == "Approved" else None,
                    managers[0]["id"] if status == "Approved" else None,
                    spec["store"],
                    (template or {}).get("tag_process") or spec.get("process"),
                    (template or {}).get("tag_system") or "Shopify",
                    SAMPLE_SOURCE, f"sample-{index + 1}",
                    now.isoformat(timespec="seconds"),
                    spec.get("sync_status", "Synced"),
                    "Failed" if spec.get("sync_status") == "Data Validation Failed" else "Passed",
                    spec.get("validation_message"),
                    stamped, stamped,
                ),
            )
            task_id = cur.lastrowid

            # Checklist: template's own items, or the ad-hoc list on the spec.
            if spec.get("custom_checks"):
                items = [(label, mandatory, proof) for label, mandatory, proof in spec["custom_checks"]]
            elif template:
                items = [
                    (row["label"], row["is_mandatory"], row["requires_proof"])
                    for row in conn.execute(
                        "SELECT label, is_mandatory, requires_proof FROM task_template_checklists"
                        " WHERE template_id = ? ORDER BY sort_order, id",
                        (template["id"],),
                    )
                ]
            else:
                items = []

            done_count = spec["checks"][0]

            # Proof first, so a completed item that needs it can point at a real
            # row — the same rule the API enforces on a live tick.
            evidence_id = None
            proof = spec.get("proof") or (spec.get("blocker") or {}).get("proof")
            if proof:
                context = "blocked" if spec.get("blocker") and not spec.get("proof") else "completion"
                evidence_id = conn.execute(
                    "INSERT INTO task_evidence"
                    " (task_id, context, kind, external_url, caption, uploaded_by, uploaded_at)"
                    " VALUES (?,?,?,?,?,?,?)",
                    (task_id, context, proof[0], proof[1], "sample evidence",
                     assignee["id"], stamped),
                ).lastrowid

            for order, (label, mandatory, needs_proof) in enumerate(items):
                completed = order < done_count
                conn.execute(
                    "INSERT INTO task_checklists"
                    " (task_id, label, is_mandatory, requires_proof, is_completed,"
                    "  completed_by, completed_at, evidence_id, sort_order)"
                    " VALUES (?,?,?,?,?,?,?,?,?)",
                    (
                        task_id, label, mandatory, needs_proof, int(completed),
                        assignee["id"] if completed else None,
                        stamped if completed else None,
                        evidence_id if (completed and needs_proof) else None,
                        order,
                    ),
                )

            if spec.get("blocker"):
                blocker = spec["blocker"]
                conn.execute(
                    "INSERT INTO task_escalations"
                    " (task_id, blocked_by, blocked_at, blocked_reason, detailed_description,"
                    "  escalation_owner_id, escalated_at, resolution_status)"
                    " VALUES (?,?,?,?,?,?,?,'Open')",
                    (task_id, assignee["id"], stamped, blocker["reason"], blocker["description"],
                     escalation_owner["id"], stamped),
                )

            conn.execute(
                "INSERT INTO task_activity"
                " (task_id, user_id, user_name, user_role, action, new_value, created_at)"
                " VALUES (?,?,?,?,'created',?,?)",
                (task_id, creator, managers[0]["name"], managers[0]["role"], spec["title"], stamped),
            )
            created += 1

    return {"created": created, "skipped": 0, "reason": "seeded"}


if __name__ == "__main__":
    init_task_tracker()
    # Sample tasks are seeded only on a direct run, never on app startup.
    _seed = seed_sample_tasks(force="--force" in sys.argv)
    with get_db() as _c:
        _tables = [
            r["name"]
            for r in _c.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND"
                " (name LIKE 'task%' OR name = 'employee_workload_cache') ORDER BY name"
            )
        ]
        _templates = _c.execute("SELECT COUNT(*) AS n FROM task_templates").fetchone()["n"]
        _items = _c.execute("SELECT COUNT(*) AS n FROM task_template_checklists").fetchone()["n"]
    assert "tasks" in _tables, _tables
    assert "task_checklists" in _tables, _tables
    assert "task_evidence" in _tables, _tables
    assert "task_escalations" in _tables, _tables
    assert "task_templates" in _tables, _tables
    assert "employee_workload_cache" in _tables, _tables
    assert _templates >= 3, _templates
    assert _items >= 12, _items
    # Running twice must not duplicate anything.
    init_task_tracker()
    _again = seed_sample_tasks()
    with get_db() as _c:
        assert _c.execute("SELECT COUNT(*) AS n FROM task_templates").fetchone()["n"] == _templates
        _samples = _c.execute(
            "SELECT COUNT(*) AS n FROM tasks WHERE source_system = ?", (SAMPLE_SOURCE,)
        ).fetchone()["n"]
        _by_status = dict(
            _c.execute(
                "SELECT status, COUNT(*) FROM tasks WHERE source_system = ? GROUP BY status",
                (SAMPLE_SOURCE,),
            ).fetchall()
        )
        _blocked_with_proof = _c.execute(
            "SELECT COUNT(DISTINCT t.id) AS n FROM tasks t"
            " JOIN task_escalations e ON e.task_id = t.id AND e.resolution_status = 'Open'"
            " JOIN task_evidence v ON v.task_id = t.id"
            " WHERE t.source_system = ? AND t.status = 'Blocked'",
            (SAMPLE_SOURCE,),
        ).fetchone()["n"]
    assert _again["created"] == 0, f"second seed must be a no-op, got {_again}"
    assert _samples == len(_SAMPLE_TASKS), f"{_samples} sample tasks, expected {len(_SAMPLE_TASKS)}"
    # Every lifecycle column must be represented or the board demo has holes.
    for _status in ("Not Started", "Work in Progress", "Blocked",
                    "Needs Approval", "Complete", "Approved"):
        assert _by_status.get(_status), f"no sample task in '{_status}': {_by_status}"
    assert _blocked_with_proof == _by_status["Blocked"], "a blocked sample task has no evidence"
    print(
        f"task_tracker_schema OK — {len(_tables)} tables, {_templates} templates,"
        f" {_items} checklist items, {_samples} sample tasks"
        f" ({', '.join(f'{k}: {v}' for k, v in sorted(_by_status.items()))})"
    )
