"""Pick Desk API (spec section 6). Mounted at /api/pick-desk.

Access (spec section 9), all through authz permissions so an admin can adjust
them per role or per user in the hitl.db permissions table:
  pick_desk.view   Picker: see the board, change status/notes/rack, print.
  pick_desk.lead   Lead: + manual add, imports, move sections, bulk, remove,
                   quantity, rack memory and closeouts.
  pick_desk.owner  Owner: + routing lists, ingest switches, undo old imports.
Defaults: employee -> picker, manager -> lead, admin -> everything.

Errors use {code, message, field?}. Permission errors come from FastAPI as
{"detail": {code, message}}.
"""
from __future__ import annotations

import asyncio
import functools
import json
from contextlib import contextmanager
from typing import Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

import authz
from auth import get_current_user
from database import get_db
from services.pick_desk import backstop, closeouts, importer, ingest_admin, rack_memory, repo, rules, settings, sheet, sheet_import, shopify_client, stream, webhooks
from services.pick_desk import shopify_ingest as ingest
from services.pick_desk.days import working_day

router = APIRouter(prefix="/api/pick-desk", tags=["pick-desk"])

# ── Permissions ──────────────────────────────────────────────────────────────

PERM_PICKER = authz.register_permission(
    "pick_desk", "view", default_roles=(authz.EMPLOYEE, authz.MANAGER),
    description="Pick Desk: see the board, change status, notes and rack, print")
PERM_LEAD = authz.register_permission(
    "pick_desk", "lead", default_roles=(authz.MANAGER,),
    description="Pick Desk: import, add, move, bulk actions, remove, rack memory, closeouts")
PERM_OWNER = authz.register_permission(
    "pick_desk", "owner",
    description="Pick Desk: routing lists, store ingest switches, undo old imports")

LEVELS = {
    "picker": (PERM_PICKER, PERM_LEAD, PERM_OWNER),
    "lead": (PERM_LEAD, PERM_OWNER),
    "owner": (PERM_OWNER,),
}


def has_level(user: dict, level: str) -> bool:
    return any(authz.is_allowed(user, perm) for perm in LEVELS[level])


def _need(level: str):
    def dependency(user: dict = Depends(get_current_user)) -> dict:
        if not has_level(user, level):
            raise HTTPException(status_code=403, detail={
                "code": "forbidden",
                "message": f"You need the Pick Desk {level} role for this."})
        return user
    return dependency


picker = _need("picker")
lead = _need("lead")
owner = _need("owner")


def actor_of(user: dict) -> str:
    return f"user:{user['id']}"


# ── Database access (tests replace this) ─────────────────────────────────────

@contextmanager
def _db(write: bool = False):
    with get_db(write=write) as conn:
        yield conn


# ── Error mapping ────────────────────────────────────────────────────────────

_STATUS = {"stale": 409, "duplicate": 409, "preview_mismatch": 409, "touched": 409, "already_undone": 409,
           "not_found": 404, "forbidden": 403, "too_old": 403, "file_too_big": 413, "sheet_unreadable": 502}


def _error(e: rules.RuleError) -> JSONResponse:
    body = e.as_dict()
    if isinstance(e, repo.StaleError):
        body["current"] = e.current
    elif isinstance(e, repo.BulkStaleError):
        body["stale_ids"] = e.stale_ids
    elif isinstance(e, repo.DuplicateError):
        body["existing_id"] = e.existing_id
    body.update(getattr(e, "extra", {}))
    return JSONResponse(status_code=_STATUS.get(e.code, 400), content=body)


def handled(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except rules.RuleError as e:
            return _error(e)
    return wrapper


# ── Request models ───────────────────────────────────────────────────────────

class LineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sku: str = Field(max_length=200)
    order: str = Field(default="", max_length=60)
    channel: str = Field(default="", max_length=40)
    qty: int | str | None = None
    rack: str = Field(default="", max_length=20)
    section: Optional[str] = None
    notes: str = Field(default="", max_length=600)
    force_duplicate: bool = False
    reason: str = Field(default="", max_length=300)


class LinePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int
    status: Optional[str] = None
    notes: Optional[str] = Field(default=None, max_length=600)
    rack: Optional[str] = Field(default=None, max_length=20)
    qty: Optional[int | str] = None
    section: Optional[str] = None


class LineContentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: dict[Literal["subtasks", "files", "tags"], dict] = Field(min_length=1, max_length=3)


class BulkItem(BaseModel):
    id: str
    version: int


class BulkIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[BulkItem] = Field(max_length=repo.MAX_BULK)
    action: Literal["picked", "oos", "move", "archive"]
    section: Optional[str] = None


class RackIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rack: str = Field(max_length=20)


class CloseoutIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    style: str = Field(max_length=120)
    style_number: str = Field(default="", max_length=60)
    color: str = Field(default="", max_length=60)
    retail_price: float | str | None = None
    closeout_price: float | str | None = None
    active: bool = True


class ImportIn(BaseModel):
    """A file (base64) or pasted text, the person's final column map and destination."""
    model_config = ConfigDict(extra="forbid")
    kind: Literal["csv", "paste"] = "csv"
    file_name: str = Field(default="", max_length=260)
    content_b64: Optional[str] = Field(default=None, max_length=importer.MAX_BYTES * 2)
    text: Optional[str] = Field(default=None, max_length=importer.MAX_BYTES)
    column_map: Optional[dict] = None
    default_channel: str = Field(default="SHOPIFY", max_length=40)
    force_section: Optional[str] = None
    expected: Optional[dict] = None  # commit only: the counts the person saw in the preview


class PrintedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line_ids: list[str] = Field(max_length=sheet.MAX_PRINTED_IDS)
    title: str = Field(default="Pick list", max_length=200)


class SwitchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class EnableStoresIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stores: list[str] = Field(min_length=1, max_length=len(ingest_admin.STORES))


class RegisterIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_url: str = Field(max_length=300)


class SheetIn(BaseModel):
    """Where to read the old Orders sheet from: its Google Sheets link, or an .xlsx export of it."""
    model_config = ConfigDict(extra="forbid")
    sheet_url: Optional[str] = Field(default=None, max_length=400)
    xlsx_b64: Optional[str] = Field(default=None, max_length=sheet_import.MAX_XLSX_BYTES * 2)
    expected: Optional[dict] = None  # load only: the counts the Owner saw in the check
    allow_incomplete: bool = False  # load only: rows missing a SKU or order number load too, showing "-"


class ListsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sale_style_prefixes: Optional[list[str]] = Field(default=None, max_length=200)
    style_overrides: Optional[list[str]] = Field(default=None, max_length=200)


# ── Helpers ──────────────────────────────────────────────────────────────────

def _prepare_manual(conn, body: LineIn) -> dict:
    ctx = settings.load_rule_context(conn)
    return rules.prepare_line(
        {"sku": body.sku, "order": body.order, "channel": body.channel, "qty": body.qty,
         "typed_rack": body.rack, "notes": body.notes, "section": body.section or ""},
        ctx, store="manual")


# ── Who am I / settings ──────────────────────────────────────────────────────

@router.get("/me")
def me(user: dict = Depends(picker)):
    return {"user_id": user["id"], "picker": True, "lead": has_level(user, "lead"),
            "owner": has_level(user, "owner")}


@router.get("/settings")
def get_settings(user: dict = Depends(picker)):
    with _db() as conn:
        return {
            "sale_style_prefixes": settings.get_setting(conn, "sale_style_prefixes"),
            "style_overrides": settings.get_setting(conn, "style_overrides"),
            "channels": list(rules.KNOWN_CHANNELS),
            "sections": list(rules.SECTIONS),
            "statuses": rules.STATUS_LABELS,
            "today": working_day(),
        }


@router.put("/settings/lists")
@handled
def put_lists(body: ListsIn, user: dict = Depends(owner)):
    with _db(write=True) as conn:
        saved = {}
        for key in ("sale_style_prefixes", "style_overrides"):
            values = getattr(body, key)
            if values is not None:
                saved[key] = settings.set_prefix_list(conn, key, values, actor=actor_of(user))
    return saved


# ── Lines ────────────────────────────────────────────────────────────────────

@router.get("/pick-lines")
@handled
def list_pick_lines(
    section: Optional[str] = None,
    status: str = "unfinished",
    channel: Optional[str] = None,
    q: Optional[str] = Query(default=None, max_length=100),
    store: Optional[str] = None,
    pick_date: Optional[str] = None,
    cursor: Optional[str] = None,
    limit: int = Query(default=repo.PAGE_SIZE, ge=1, le=repo.PAGE_SIZE),
    user: dict = Depends(picker),
):
    today = working_day()
    with _db() as conn:
        out = repo.list_lines(conn, section=section, status=status, channel=channel, q=q,
                              store=store, pick_date=pick_date, cursor=cursor, limit=limit, today=today)
    out["today"] = today
    return out


@router.get("/pick-lines/summary")
def pick_lines_summary(pick_date: Optional[str] = None, user: dict = Depends(picker)):
    with _db() as conn:
        return {"sections": repo.summary(conn, pick_date=pick_date), "today": working_day()}


@router.post("/pick-lines/preview")
@handled
def preview_line(body: LineIn, user: dict = Depends(lead)):
    """What a typed line would become, without saving (manual entry hints)."""
    with _db() as conn:
        prepared = _prepare_manual(conn, body)
        prepared["duplicate_of"] = repo.find_duplicate(conn, prepared["sku"], prepared["order_ref"], "manual")
    return prepared


@router.post("/pick-lines", status_code=201)
@handled
def add_pick_line(body: LineIn, user: dict = Depends(lead)):
    reason = body.reason if body.force_duplicate else None
    if body.force_duplicate and not body.reason.strip():
        raise rules.RuleError("reason_required", "Say why you are adding a duplicate.", "reason")
    with _db(write=True) as conn:
        prepared = _prepare_manual(conn, body)
        line = repo.add_line(conn, prepared, actor=actor_of(user), force_duplicate_reason=reason)
        filled = 0
        if body.rack.strip() and line["rack_source"] == "typed" and line["section"] in rules.RACK_SECTIONS:
            res = rack_memory.set_rack(conn, line["id"], line["rack"], version=line["version"],
                                       actor=actor_of(user))
            line, filled = res["line"], res["filled_count"]
    return {"line": line, "filled_count": filled}


@router.patch("/pick-lines/{line_id}")
@handled
def patch_pick_line(line_id: str, body: LinePatch, user: dict = Depends(picker)):
    changes = {k: getattr(body, k) for k in ("status", "notes", "rack", "qty", "section")
               if k in body.model_fields_set and getattr(body, k) is not None}
    if ("qty" in changes or "section" in changes) and not has_level(user, "lead"):
        raise HTTPException(status_code=403, detail={
            "code": "forbidden", "message": "Only a lead can change quantity or move a line."})
    actor = actor_of(user)
    with _db(write=True) as conn:
        filled = 0
        rack = changes.pop("rack", None)
        line = None
        if changes:
            line = repo.update_line(conn, line_id, changes, version=body.version, actor=actor)
        if rack is not None:
            version = line["version"] if line else body.version
            res = rack_memory.set_rack(conn, line_id, rack, version=version, actor=actor)
            line, filled = res["line"], res["filled_count"]
        if line is None:
            line = repo.get_line(conn, line_id)
            if line is None:
                raise rules.RuleError("not_found", "That line no longer exists.")
            if line["version"] != body.version:
                raise repo.StaleError(line)
    return {"line": line, "filled_count": filled}


@router.post("/pick-lines/bulk")
@handled
def bulk_pick_lines(body: BulkIn, user: dict = Depends(lead)):
    with _db(write=True) as conn:
        lines = repo.bulk_update(conn, [(i.id, i.version) for i in body.items], action=body.action,
                                 section=body.section, actor=actor_of(user))
    return {"lines": lines, "count": len(lines)}


@router.delete("/pick-lines/{line_id}")
@handled
def archive_pick_line(line_id: str, version: int = Query(...), user: dict = Depends(lead)):
    with _db(write=True) as conn:
        line = repo.archive_line(conn, line_id, version=version, actor=actor_of(user))
    return {"line": line}


@router.post("/pick-lines/{line_id}/restore")
@handled
def restore_pick_line(line_id: str, user: dict = Depends(lead)):
    with _db(write=True) as conn:
        line = repo.unarchive_line(conn, line_id, actor=actor_of(user))
    return {"line": line}


@router.get("/pick-lines/{line_id}/events")
def line_events(line_id: str, user: dict = Depends(picker)):
    with _db() as conn:
        return {"events": repo.list_events(conn, line_id)}


def _require_active_line(conn, line_id: str) -> None:
    if not conn.execute("SELECT 1 FROM pick_lines WHERE id = ? AND archived_at IS NULL", (line_id,)).fetchone():
        raise HTTPException(status_code=404, detail="That pick line is no longer on the board.")


@router.get("/pick-lines/{line_id}/content")
def line_content(line_id: str, user: dict = Depends(picker)):
    with _db() as conn:
        _require_active_line(conn, line_id)
        rows = conn.execute("SELECT content_id, value_json FROM pick_desk_line_content WHERE line_id = ?", (line_id,)).fetchall()
    return {"items": {row[0]: json.loads(row[1]) for row in rows}}


@router.put("/pick-lines/{line_id}/content")
def save_line_content(line_id: str, body: LineContentIn, user: dict = Depends(picker)):
    items = {kind: json.dumps(value, ensure_ascii=False) for kind, value in body.items.items()}
    if sum(len(value.encode("utf-8")) for value in items.values()) > 250_000:
        raise HTTPException(status_code=413, detail="Pick line content is too large.")
    actor = actor_of(user)
    with _db(write=True) as conn:
        _require_active_line(conn, line_id)
        conn.executemany("""INSERT INTO pick_desk_line_content (line_id, content_id, value_json, updated_by)
                            VALUES (?, ?, ?, ?) ON CONFLICT(line_id, content_id) DO UPDATE SET
                            value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP""",
                         [(line_id, kind, value, actor) for kind, value in items.items()])
    return {"ok": True}


@router.get("/orders/{order_ref}/lines")
def order_lines(order_ref: str, user: dict = Depends(picker)):
    with _db() as conn:
        return {"lines": repo.lines_for_order(conn, order_ref)}


# ── Pick sheet (every role can print) ────────────────────────────────────────

@router.get("/pick-sheet")
@handled
def pick_sheet(section: Optional[str] = None, group: str = "section", order_ref: Optional[str] = Query(default=None, max_length=60),
               include_finished: bool = False, user: dict = Depends(picker)):
    """Lines for printing, in board order. Nothing is logged until the person prints."""
    with _db() as conn:
        return sheet.build_sheet(conn, section=section or None, group=group, order_ref=order_ref or None,
                                 include_finished=include_finished)


@router.post("/pick-sheet/printed")
@handled
def pick_sheet_printed(body: PrintedIn, user: dict = Depends(picker)):
    """Called when a person prints: one 'printed' audit row per line on the paper."""
    with _db(write=True) as conn:
        count = sheet.record_printed(conn, body.line_ids, actor=actor_of(user), title=body.title)
    return {"logged": count}


# ── Shopify webhooks (no login: Shopify signs them) ──────────────────────────

def _accept_webhook(store: str, webhook_id: str, topic: str, body_text: str) -> str:
    with _db(write=True) as conn:
        return webhooks.accept(conn, store, webhook_id, topic, body_text)


def _work_queue() -> None:
    """Runs after the 200 has gone out. The once-a-minute sweep covers anything this misses."""
    try:
        webhooks.process_queue(_db)
    except Exception as e:
        print(f"[PickDesk] webhook queue failed: {e}", flush=True)


@router.post("/webhooks/shopify/{store}")
async def shopify_webhook(store: str, request: Request, background: BackgroundTasks):
    """Verify the signature against the raw body BEFORE parsing anything, record the delivery,
    answer 200, and work the job afterwards. A repeated delivery id is answered 200 and ignored."""
    code = store.lower()
    if code not in ingest.STORE_NAMES:
        return JSONResponse(status_code=404, content={"code": "not_found", "message": "Unknown store."})
    body = await request.body()
    secrets = await asyncio.to_thread(webhooks.secrets_for_store, code)
    if not secrets:
        return JSONResponse(status_code=503, content={"code": "not_configured", "message": "No webhook secret is set up for this store."})
    if not webhooks.verify_hmac(body, request.headers.get("X-Shopify-Hmac-Sha256"), secrets):
        return JSONResponse(status_code=401, content={"code": "bad_hmac", "message": "The webhook signature does not match."})
    webhook_id = (request.headers.get("X-Shopify-Webhook-Id") or "").strip()
    if not webhook_id:
        return JSONResponse(status_code=400, content={"code": "no_webhook_id", "message": "The webhook has no id."})
    outcome = await asyncio.to_thread(_accept_webhook, code, webhook_id, (request.headers.get("X-Shopify-Topic") or "").strip(),
                                      body.decode("utf-8", "replace"))
    if outcome == "queued":
        background.add_task(_work_queue)
    return {"status": outcome}


# ── Store ingest (Lead sees, Owner changes) ──────────────────────────────────

@router.get("/ingest")
@handled
def ingest_status(user: dict = Depends(lead)):
    with _db() as conn:
        return {"stores": ingest_admin.status(conn, readiness=shopify_client.store_readiness)}


@router.put("/ingest")
@handled
def ingest_enable_stores(body: EnableStoresIn, user: dict = Depends(owner)):
    stores = dict.fromkeys(ingest_admin.check_store(store) for store in body.stores)
    actor = actor_of(user)
    with _db(write=True) as conn:
        return {"stores": [ingest_admin.set_enabled(conn, store, True, actor=actor) for store in stores]}


@router.put("/ingest/{store}")
@handled
def ingest_switch(store: str, body: SwitchIn, user: dict = Depends(owner)):
    with _db(write=True) as conn:
        return ingest_admin.set_enabled(conn, store, body.enabled, actor=actor_of(user))


@router.post("/ingest/{store}/register-webhooks")
@handled
def ingest_register(store: str, body: RegisterIn, user: dict = Depends(owner)):
    """Owner only. Creates the four webhook subscriptions on the store (it changes the store's settings)."""
    return ingest_admin.register_webhooks(ingest_admin.check_store(store), body.base_url, graphql=shopify_client.graphql)


@router.post("/ingest/{store}/check-now")
@handled
def ingest_check_now(store: str, user: dict = Depends(owner)):
    """Owner only. Runs one backstop pass now (read-only against Shopify) and returns what it found."""
    return backstop.run_store(ingest_admin.check_store(store), db=_db)


# ── One-time load from the old sheet (Owner) ─────────────────────────────────

def _sheet_data(body: SheetIn) -> dict:
    if body.xlsx_b64:
        return sheet_import.read_xlsx(importer.decode_payload(None, body.xlsx_b64))
    if body.sheet_url:
        data = sheet_import.read_google(sheet_import.parse_sheet_id(body.sheet_url))
        with _db(write=True) as conn:  # remember the link so the Owner does not paste it again
            settings.set_setting(conn, "migration_sheet_url", body.sheet_url.strip(), actor="system")
        return data
    raise rules.RuleError("no_source", "Paste the Google Sheets link or choose the Orders .xlsx file.", "sheet_url")


@router.get("/migration/sheet")
@handled
def migration_status(user: dict = Depends(owner)):
    with _db() as conn:
        return {"sheet_url": settings.get_setting(conn, "migration_sheet_url", default=""), "loads": sheet_import.list_loads(conn)}


@router.post("/migration/sheet/plan")
@handled
def migration_plan(body: SheetIn, user: dict = Depends(owner)):
    """Read the sheet and show exactly what would be loaded. Writes nothing (and never writes to the sheet)."""
    data = _sheet_data(body)
    with _db() as conn:
        return sheet_import.plan_view(sheet_import.build_plan(conn, data), conn)


@router.post("/migration/sheet/load", status_code=201)
@handled
def migration_load(body: SheetIn, user: dict = Depends(owner)):
    """Load closeouts, remembered racks and open lines in one transaction. Reads the sheet again and
    refuses (409) if it now differs from the check the Owner saw."""
    data = _sheet_data(body)
    with _db(write=True) as conn:
        return sheet_import.load(conn, data, actor=actor_of(user), expected=body.expected, allow_incomplete=body.allow_incomplete)


@router.get("/migration/sheet/{batch_id}/report.csv")
def migration_report(batch_id: str, user: dict = Depends(owner)):
    with _db() as conn:
        text = sheet_import.get_report_csv(conn, batch_id)
    if text is None:
        return JSONResponse(status_code=404, content={"code": "not_found", "message": "No parity report for that load."})
    return PlainTextResponse(text, media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="pick-desk-parity-{batch_id[:8]}.csv"'})


# ── Imports (Lead and Owner) ─────────────────────────────────────────────────

def _import_args(body: ImportIn) -> dict:
    return dict(kind=body.kind, file_name=body.file_name, column_map=body.column_map,
                default_channel=body.default_channel or "SHOPIFY", force_section=body.force_section or None)


@router.post("/imports/preview")
@handled
def preview_import(body: ImportIn, user: dict = Depends(lead)):
    raw = importer.decode_payload(body.text, body.content_b64)
    with _db() as conn:
        return importer.preview(conn, raw, **_import_args(body))


@router.post("/imports", status_code=201)
@handled
def commit_import(body: ImportIn, user: dict = Depends(lead)):
    raw = importer.decode_payload(body.text, body.content_b64)
    with _db(write=True) as conn:
        return importer.commit(conn, raw, actor=actor_of(user), expected=body.expected, **_import_args(body))


@router.get("/imports")
def recent_imports(user: dict = Depends(lead)):
    with _db() as conn:
        return {"batches": importer.list_batches(conn)}


@router.post("/imports/{batch_id}/undo")
@handled
def undo_import(batch_id: str, user: dict = Depends(lead)):
    with _db(write=True) as conn:
        return importer.undo_batch(conn, batch_id, actor=actor_of(user), is_owner=has_level(user, "owner"))


# ── Rack memory and closeouts (Lead and Owner) ───────────────────────────────

@router.get("/rack-memory")
def get_rack_memory(user: dict = Depends(lead)):
    with _db() as conn:
        return {"rows": rack_memory.list_memory(conn)}


@router.put("/rack-memory/{style}")
@handled
def put_rack_memory(style: str, body: RackIn, user: dict = Depends(lead)):
    with _db(write=True) as conn:
        return rack_memory.put_memory(conn, style, body.rack, actor=actor_of(user))


@router.get("/closeout-styles")
def get_closeouts(user: dict = Depends(lead)):
    with _db() as conn:
        return {"rows": closeouts.list_closeouts(conn)}


@router.put("/closeout-styles")
@handled
def put_closeout(body: CloseoutIn, user: dict = Depends(lead)):
    with _db(write=True) as conn:
        return closeouts.upsert_closeout(
            conn, body.style, style_number=body.style_number, color=body.color,
            retail_price=body.retail_price, closeout_price=body.closeout_price, active=body.active)


# ── Live stream ──────────────────────────────────────────────────────────────

def _poll(since: int):
    with _db() as conn:
        return stream.poll_changes(conn, since, working_day())


def _start_id() -> int:
    with _db() as conn:
        return stream.current_event_id(conn)


@router.get("/stream")
async def stream_events(request: Request, since: Optional[int] = None, user: dict = Depends(picker)):
    """Server-sent events. Browsers cannot set headers on EventSource, so the
    login token may be passed as ?token= (handled by get_current_user).
    Resumes from Last-Event-ID or ?since=; otherwise starts at 'now'."""
    header = request.headers.get("last-event-id", "")
    last = since if since is not None else int(header) if header.isdigit() else await asyncio.to_thread(_start_id)

    async def gen():
        nonlocal last
        yield "retry: 3000\n\n"
        idle = 0.0
        while not await request.is_disconnected():
            last, events = await asyncio.to_thread(_poll, last)
            for ev in events:
                kind = ev.pop("type")
                yield stream.sse_frame(kind, ev, last)
            idle = 0.0 if events else idle + stream.TICK_SECONDS
            if idle >= stream.HEARTBEAT_SECONDS:
                yield ": keep-alive\n\n"
                idle = 0.0
            await asyncio.sleep(stream.TICK_SECONDS)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})
