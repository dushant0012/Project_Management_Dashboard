"""
Task Tracker — evidence and completion proof engine (doc §3, §4, §13).

The doc's fifth question is *"WHAT PROOF is required before the action can
happen?"*, and §4 is blunt about where that question gets answered:

    "Frontend buttons must never be treated as proof of permission or
     completion. The backend must independently validate all completion
     requirements."

So every check in this file runs server-side against the database, never
against anything the client asserts.

Three jobs live here:

* §3 — a Blocked/Stuck report is refused unless it carries a reason, a real
  description, at least one proof, and an escalation owner.
* §4 — a task cannot enter the approval workflow until its mandatory checklist
  is complete, its required proofs exist, and its links point somewhere real.
* §13 — a task whose source data failed to sync or validate cannot be signed
  off at all, because completing it would bless numbers nobody trusts.
"""
from __future__ import annotations

import re
import sqlite3
from urllib.parse import urlparse

from fastapi import HTTPException

from services.task_tracker_schema import EVIDENCE_KINDS

# ── Upload limits ────────────────────────────────────────────────────────────

MAX_UPLOAD_BYTES = 25 * 1024 * 1024   # 25 MB

ALLOWED_MIME: dict[str, set[str]] = {
    "screenshot": {"image/png", "image/jpeg", "image/webp", "image/gif"},
    "video": {"video/mp4", "video/webm", "video/quicktime"},
    "document": {
        "application/pdf",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
}

# A browser-supplied Content-Type is trivially forged, so the declared type is
# cross-checked against the file's own leading bytes before anything is stored.
_MAGIC: list[tuple[bytes, set[str]]] = [
    (b"\x89PNG\r\n\x1a\n", {"image/png"}),
    (b"\xff\xd8\xff", {"image/jpeg"}),
    (b"GIF87a", {"image/gif"}),
    (b"GIF89a", {"image/gif"}),
    (b"%PDF-", {"application/pdf"}),
    (b"\x1aE\xdf\xa3", {"video/webm"}),
    (b"\xd0\xcf\x11\xe0", {"application/msword"}),
    (
        b"PK\x03\x04",
        {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
    ),
]


class ProofError(HTTPException):
    """422 with a machine-readable body the UI can render as a checklist.

    A single flat string would force the employee to fix one problem, resubmit,
    and discover the next.  ``missing`` carries every unmet requirement at once.
    """

    def __init__(self, missing: list[str], error: str = "proof_incomplete", status_code: int = 422):
        super().__init__(
            status_code=status_code,
            detail={"error": error, "missing": missing, "message": missing[0] if missing else error},
        )


# ── §3 / §4 — link verification ──────────────────────────────────────────────

# Each accepted proof kind knows which hosts can legitimately serve it.  A
# "Google Sheet link" that points at a random domain is not a Google Sheet.
_ALLOWED_HOSTS: dict[str, tuple[str, ...]] = {
    "sheet": ("docs.google.com",),
    "document": ("docs.google.com", "drive.google.com", "www.dropbox.com", "dropbox.com"),
    "video": (
        "drive.google.com",
        "loom.com",
        "www.loom.com",
        "youtu.be",
        "youtube.com",
        "www.youtube.com",
        "vimeo.com",
    ),
    "screenshot": ("drive.google.com", "docs.google.com", "res.cloudinary.com", "i.imgur.com"),
    "shopify": ("admin.shopify.com",),   # *.myshopify.com handled by suffix rule
    "other": (),                          # any https URL
}

# Beyond the host, these kinds must look like the thing they claim to be — a
# Google Drive folder link is not a spreadsheet, and a store's front page is
# not evidence that a product was updated.
_PATH_SHAPE: dict[str, re.Pattern[str]] = {
    "sheet": re.compile(r"^/spreadsheets/d/[A-Za-z0-9_-]{10,}"),
    # Shopify serves its admin under two shapes and both are in daily use:
    #   modern  https://admin.shopify.com/store/<slug>/products/123
    #   legacy  https://<store>.myshopify.com/admin/products/123
    # The modern one carries no "/admin/" segment at all.  Insisting on one
    # rejected every admin link this company actually holds — 43,459 rows in
    # product_cache use the modern shape and none use the legacy one — so the
    # rule would have refused real evidence and accepted nothing.
    "shopify": re.compile(
        r"^(?:/store/[A-Za-z0-9_-]+(?:/admin)?|/admin)"
        r"/(?:products|variants|orders|draft_orders|inventory|collections|customers)"
        r"(?:/\d+)?(?:/.*)?$"
    ),
    "video": re.compile(r"^/(share/|file/d/|watch|embed/|[A-Za-z0-9_-]{6,})"),
}

_SHOPIFY_SUFFIX = ".myshopify.com"


def validate_evidence_url(kind: str, raw_url: str) -> str:
    """Return the normalised URL, or raise 422 explaining exactly what is wrong."""
    if kind not in EVIDENCE_KINDS:
        raise ProofError([f"Unknown proof type '{kind}'. Allowed: {', '.join(EVIDENCE_KINDS)}"])

    url = (raw_url or "").strip()
    if not url:
        raise ProofError(["Proof link cannot be empty"])

    parsed = urlparse(url)
    if parsed.scheme != "https":
        raise ProofError([f"Proof link must start with https:// (got '{parsed.scheme or 'no scheme'}')"])
    host = (parsed.netloc or "").lower().split(":")[0]
    if not host or "." not in host:
        raise ProofError(["Proof link has no valid domain"])

    hosts = _ALLOWED_HOSTS.get(kind, ())
    if hosts:
        ok = host in hosts
        if not ok and kind == "shopify":
            ok = host.endswith(_SHOPIFY_SUFFIX)
        if not ok:
            expected = list(hosts)
            if kind == "shopify":
                expected.append("*" + _SHOPIFY_SUFFIX)
            raise ProofError(
                [f"A '{kind}' proof must link to {', '.join(expected)} — got '{host}'"]
            )

    shape = _PATH_SHAPE.get(kind)
    if shape and not shape.match(parsed.path or "/"):
        raise ProofError([
            f"That does not look like a {kind} link. "
            + {
                "sheet": "Expected a spreadsheet URL like https://docs.google.com/spreadsheets/d/<id>",
                "shopify": "Expected an admin URL like "
                           "https://admin.shopify.com/store/<store>/products/123",
                "video": "Expected a share link, e.g. https://www.loom.com/share/<id>",
            }[kind]
        ])

    return parsed.geturl()


def validate_evidence_upload(kind: str, mime_type: str | None, content: bytes, filename: str) -> str:
    """Check a file upload before it is written to disk.  Returns the trusted MIME."""
    allowed = ALLOWED_MIME.get(kind)
    if allowed is None:
        raise ProofError([
            f"'{kind}' proof cannot be uploaded as a file — attach a link instead"
        ])

    size = len(content)
    if size == 0:
        raise ProofError([f"'{filename}' is empty"])
    if size > MAX_UPLOAD_BYTES:
        raise ProofError(
            [f"'{filename}' is {size // 1024 // 1024} MB — the limit is {MAX_UPLOAD_BYTES // 1024 // 1024} MB"],
            error="file_too_large",
            status_code=413,
        )

    declared = (mime_type or "").split(";")[0].strip().lower()
    if declared not in allowed:
        raise ProofError([
            f"'{declared or 'unknown'}' is not accepted for a {kind}. "
            f"Allowed: {', '.join(sorted(allowed))}"
        ])

    # The bytes have the final say.  MP4/MOV carry 'ftyp' at offset 4 rather
    # than at the start, so they are matched separately.
    head = content[:16]
    sniffed: set[str] | None = None
    for signature, types in _MAGIC:
        if head.startswith(signature):
            sniffed = types
            break
    if sniffed is None and content[4:8] == b"ftyp":
        sniffed = {"video/mp4", "video/quicktime"}
    if sniffed is None and head.startswith(b"RIFF") and content[8:12] == b"WEBP":
        sniffed = {"image/webp"}

    if sniffed is None:
        raise ProofError([
            f"'{filename}' is not a recognised {kind} file — its contents do not match any allowed format"
        ])
    if declared not in sniffed:
        raise ProofError([
            f"'{filename}' claims to be {declared} but its contents are not. Upload rejected."
        ])
    return declared


# ── §3 — blocked / stuck reports ─────────────────────────────────────────────

MIN_DESCRIPTION_CHARS = 20


def validate_block_report(payload: dict, template: sqlite3.Row | dict | None) -> dict:
    """Every field §3 demands, checked before a task is allowed to go Blocked.

    Returns the cleaned report.  Raises 422 listing *all* the gaps at once.
    """
    missing: list[str] = []

    reason = (payload.get("blocked_reason") or payload.get("reason") or "").strip()
    description = (payload.get("detailed_description") or payload.get("description") or "").strip()
    evidence = payload.get("evidence") or []
    owner = payload.get("escalation_owner_id")

    if len(reason) < 3:
        missing.append("Reason is required (what is blocking you)")
    if not description:
        missing.append("Description of the issue is required")
    elif len(description) < MIN_DESCRIPTION_CHARS:
        missing.append(
            f"Describe the issue in at least {MIN_DESCRIPTION_CHARS} characters — "
            f"what you tried and where it failed (currently {len(description)})"
        )
    if not evidence:
        missing.append("At least one proof is required (screenshot, video, doc, sheet or Shopify link)")

    if owner is None and template is not None:
        owner = template["escalation_user_id"] if "escalation_user_id" in template.keys() else None
    if owner is None:
        missing.append("An escalation owner must be selected")

    if missing:
        raise ProofError(missing, error="block_evidence_missing")

    # Links are only checked once the required fields are all present, so the
    # employee is not told about a malformed URL while four other fields are
    # still blank.
    cleaned: list[dict] = []
    for item in evidence:
        kind = (item.get("kind") or "other").strip().lower()
        url = validate_evidence_url(kind, item.get("url") or item.get("external_url") or "")
        cleaned.append({"kind": kind, "url": url, "caption": (item.get("caption") or "").strip() or None})

    return {
        "blocked_reason": reason,
        "detailed_description": description,
        "escalation_owner_id": int(owner),
        "evidence": cleaned,
    }


# ── §4 / §13 — completion proof ──────────────────────────────────────────────

def verify_completion_proofs(conn: sqlite3.Connection, task: dict) -> None:
    """Refuse to let a task enter the completion/approval workflow unmet.

    Everything is read from the database inside the caller's transaction — the
    request body has no say in whether the proof exists.
    """
    missing: list[str] = []

    checklist = conn.execute(
        "SELECT label, is_mandatory, is_completed, requires_proof, evidence_id"
        "  FROM task_checklists WHERE task_id = ? ORDER BY sort_order, id",
        (task["id"],),
    ).fetchall()

    for row in checklist:
        if row["is_mandatory"] and not row["is_completed"]:
            missing.append(f"Checklist item not done: {row['label']}")
        elif row["is_completed"] and row["requires_proof"] and row["evidence_id"] is None:
            missing.append(f"Proof not attached for: {row['label']}")

    # Completion proof must be evidence gathered *for* the completion, not the
    # screenshot that was attached months ago to explain a blocker.
    proof_count = conn.execute(
        "SELECT COUNT(*) AS n FROM task_evidence"
        "  WHERE task_id = ? AND context IN ('completion','general')",
        (task["id"],),
    ).fetchone()["n"]

    required_count = 0
    if task.get("template_id"):
        template = conn.execute(
            "SELECT requires_evidence, min_evidence_count FROM task_templates WHERE id = ?",
            (task["template_id"],),
        ).fetchone()
        if template:
            if template["requires_evidence"]:
                required_count = max(1, template["min_evidence_count"] or 1)
            else:
                required_count = template["min_evidence_count"] or 0

    if proof_count < required_count:
        missing.append(
            f"{required_count} completion proof(s) required, {proof_count} attached"
        )

    # §13 — never sign off on data the system itself could not verify.
    sync_status = task.get("sync_status") or "Synced"
    if sync_status in ("Sync Failed", "Data Validation Failed"):
        detail = task.get("validation_message") or "resolve the source before completing"
        missing.append(f"Source data is '{sync_status}' — {detail}")
    if (task.get("validation_status") or "Passed") != "Passed":
        missing.append(f"Data validation is '{task.get('validation_status')}' — cannot complete")

    if missing:
        raise ProofError(missing)


def completion_readiness(conn: sqlite3.Connection, task: dict) -> dict:
    """The same rules, reported instead of enforced.

    The task popup uses this to show *before* the button is pressed what is
    still outstanding.  Enforcement still happens in verify_completion_proofs;
    this is a preview of it, never a substitute.
    """
    try:
        verify_completion_proofs(conn, task)
    except ProofError as exc:
        return {"ready": False, "blockers": exc.detail["missing"]}
    return {"ready": True, "blockers": []}


if __name__ == "__main__":
    import tempfile
    from pathlib import Path

    def denied(fn, *args, expect: int = 422, **kw):
        try:
            fn(*args, **kw)
        except HTTPException as exc:
            assert exc.status_code == expect, (exc.status_code, exc.detail)
            return exc
        raise AssertionError(f"expected refusal for {args}")

    # ── URL validation ───────────────────────────────────────────────
    assert validate_evidence_url("sheet", "https://docs.google.com/spreadsheets/d/1eK2MzS4OIKF/edit")
    assert validate_evidence_url("shopify", "https://thedressoutlet.myshopify.com/admin/products/8899")
    assert validate_evidence_url("shopify", "https://admin.shopify.com/store/tdo/admin/products/12")
    # The shape every admin_link in product_cache actually uses.
    assert validate_evidence_url(
        "shopify", "https://admin.shopify.com/store/thedressoutlet/products/5265831239"
    )
    assert validate_evidence_url("shopify", "https://admin.shopify.com/store/tdo/orders/1122")
    assert validate_evidence_url("video", "https://www.loom.com/share/abc123def456")
    assert validate_evidence_url("other", "https://anything.example.com/x")

    denied(validate_evidence_url, "sheet", "http://docs.google.com/spreadsheets/d/1eK2")   # not https
    denied(validate_evidence_url, "sheet", "https://evil.example.com/spreadsheets/d/1eK2")  # wrong host
    denied(validate_evidence_url, "sheet", "https://drive.google.com/file/d/1eK2")          # wrong host
    denied(validate_evidence_url, "sheet", "https://docs.google.com/document/d/1eK2")       # wrong shape
    denied(validate_evidence_url, "shopify", "https://thedressoutlet.myshopify.com/")       # storefront
    denied(validate_evidence_url, "shopify", "https://notmyshop.example.com/admin/products/1")
    denied(validate_evidence_url, "other", "asdf")
    denied(validate_evidence_url, "wizardry", "https://x.com/y")

    # ── Upload validation, including the forged content-type ─────────
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    assert validate_evidence_upload("screenshot", "image/png", png, "shot.png") == "image/png"

    exe = b"MZ\x90\x00" + b"\x00" * 64                       # a Windows binary...
    denied(validate_evidence_upload, "screenshot", "image/png", exe, "shot.png")  # ...calling itself a PNG
    denied(validate_evidence_upload, "screenshot", "application/x-msdownload", exe, "x.exe")
    denied(validate_evidence_upload, "screenshot", "image/png", b"", "empty.png")
    denied(validate_evidence_upload, "screenshot", "image/png", b"\x89PNG\r\n\x1a\n" + b"\x00" * MAX_UPLOAD_BYTES,
           "huge.png", expect=413)
    denied(validate_evidence_upload, "sheet", "image/png", png, "x.png")  # sheets are links, not files
    assert validate_evidence_upload("document", "application/pdf", b"%PDF-1.7\n" + b"0" * 32, "d.pdf")

    # ── §3 block report ──────────────────────────────────────────────
    good = {
        "blocked_reason": "Shopify API returning 429",
        "detailed_description": "Tried pushing the price update 3 times, every call returns rate limited.",
        "escalation_owner_id": 2,
        "evidence": [{"kind": "screenshot", "url": "https://drive.google.com/file/d/abc", "caption": "error"}],
    }
    cleaned = validate_block_report(good, None)
    assert cleaned["escalation_owner_id"] == 2
    assert cleaned["evidence"][0]["kind"] == "screenshot"

    exc = denied(validate_block_report, {"reason": "", "description": "", "evidence": []}, None)
    assert len(exc.detail["missing"]) == 4, exc.detail          # all four gaps reported at once
    denied(validate_block_report, {**good, "detailed_description": "too short"}, None)
    denied(validate_block_report, {**good, "evidence": []}, None)
    denied(validate_block_report, {**good, "escalation_owner_id": None}, None)

    # Template supplies the escalation owner when the employee does not pick one.
    from_template = validate_block_report(
        {**good, "escalation_owner_id": None}, {"escalation_user_id": 9}
    )
    assert from_template["escalation_owner_id"] == 9

    # ── §4 / §13 completion, against a real SQLite database ──────────
    tmp = Path(tempfile.mkdtemp()) / "proof_check.db"
    db = sqlite3.connect(tmp)
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE task_checklists (id INTEGER PRIMARY KEY, task_id INT, label TEXT,
            is_mandatory INT, requires_proof INT, is_completed INT, evidence_id INT, sort_order INT);
        CREATE TABLE task_evidence (id INTEGER PRIMARY KEY, task_id INT, context TEXT);
        CREATE TABLE task_templates (id INTEGER PRIMARY KEY, requires_evidence INT, min_evidence_count INT);
        INSERT INTO task_templates VALUES (1, 1, 1);
        INSERT INTO task_checklists VALUES (1, 5, 'Data checked', 1, 0, 0, NULL, 0);
        INSERT INTO task_checklists VALUES (2, 5, 'Shopify updated', 1, 1, 0, NULL, 1);
        INSERT INTO task_checklists VALUES (3, 5, 'Internal note', 0, 0, 0, NULL, 2);
    """)
    task = {"id": 5, "template_id": 1, "sync_status": "Synced", "validation_status": "Passed"}

    exc = denied(verify_completion_proofs, db, task)
    assert len(exc.detail["missing"]) == 3, exc.detail   # 2 checklist + 1 evidence
    assert not completion_readiness(db, task)["ready"]

    db.execute("UPDATE task_checklists SET is_completed = 1 WHERE id IN (1, 2)")
    exc = denied(verify_completion_proofs, db, task)
    # Optional item stays unticked and must not block; the proof gaps remain.
    assert any("Proof not attached" in m for m in exc.detail["missing"]), exc.detail
    assert not any("Internal note" in m for m in exc.detail["missing"]), exc.detail

    db.execute("INSERT INTO task_evidence VALUES (11, 5, 'completion')")
    db.execute("UPDATE task_checklists SET evidence_id = 11 WHERE id = 2")
    verify_completion_proofs(db, task)                    # now clean
    assert completion_readiness(db, task)["ready"]

    # Blocked-context evidence must not satisfy a completion requirement.
    db.execute("UPDATE task_evidence SET context = 'blocked' WHERE id = 11")
    denied(verify_completion_proofs, db, task)
    db.execute("UPDATE task_evidence SET context = 'completion' WHERE id = 11")

    # §13 — a failed source blocks sign-off even with a perfect checklist.
    denied(verify_completion_proofs, db, {**task, "sync_status": "Sync Failed"})
    denied(verify_completion_proofs, db, {**task, "validation_status": "Failed"})
    verify_completion_proofs(db, {**task, "sync_status": "Synced"})

    db.close()
    print("task_proof_validator OK — links, uploads, block reports and completion gates verified")
