"""Authenticated MCP access to the same cards edited by Task Management."""
from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
from datetime import date, datetime, timezone
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from config import settings
from auth import is_task_mcp, task_mcp_principal
from database import atomic_db, get_db
from services import task_directory, work_item_ops
from services.task_management_bots import bot_out, utc_times, completion_snapshot, list_reports, bot_work_summary

logger = logging.getLogger(__name__)
Identifier = Annotated[str, Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9_.:-]+$')]
Text = Annotated[str, Field(min_length=1, max_length=5000)]
Priority = Literal['Urgent', 'High', 'Medium', 'Low']
Availability = Literal['available', 'busy', 'offline', 'unknown']


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, str_strip_whitespace=True)


class Page(Input):
    cursor: Annotated[str, Field(min_length=1, max_length=128)] | None = None
    limit: int = Field(50, ge=1, le=100)


class TaskList(Page):
    project_id: Annotated[str, Field(min_length=1, max_length=120)] | None = None
    list_id: Identifier | None = None
    space_id: Identifier | None = None
    status: Annotated[str, Field(min_length=1, max_length=60)] | None = None
    assignee: Annotated[str, Field(min_length=1, max_length=120)] | None = None
    bot_id: Identifier | None = None
    style: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    search: Annotated[str, Field(min_length=1, max_length=200)] | None = None


class TaskRef(Input):
    task_id: int = Field(gt=0)


class Write(Input):
    request_id: Identifier


class TaskWrite(Write, TaskRef):
    pass


class Fields(Input):
    title: Annotated[str, Field(min_length=1, max_length=300)] | None = None
    description: Annotated[str, Field(max_length=20000)] | None = None
    priority: Priority | None = None
    due_date: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    style: Annotated[str, Field(max_length=200)] | None = None
    list_id: Identifier | None = None
    project_id: Annotated[str, Field(max_length=120)] | None = None

    @field_validator('due_date', 'start_date', 'end_date')
    @classmethod
    def valid_date(cls, value):
        if value not in (None, '') and (date.fromisoformat(value).isoformat() != value):
            raise ValueError('Use YYYY-MM-DD')
        return value


class Create(Write, Fields):
    title: Annotated[str, Field(min_length=1, max_length=300)]
    person_id: int | None = Field(None, gt=0)
    bot_id: Identifier | None = None


class EditOp(Input):
    target: Literal['steps', 'checklist', 'tags', 'files']
    op: Literal['add', 'update', 'delete', 'move', 'set', 'set_all']
    path: list[Identifier] = Field(default_factory=list, max_length=5)
    step_path: list[Identifier] = Field(default_factory=list, max_length=5)
    id: Identifier | None = None
    index: int | None = Field(None, ge=0, le=10000)
    kind: Literal['source', 'images', 'videos'] | None = None
    value: object = None


class Update(TaskWrite):
    changes: Fields = Field(default_factory=Fields)
    ops: list[EditOp] = Field(default_factory=list, max_length=100)


class ChangeStatus(TaskWrite):
    status: Literal['Open', 'Not Started', 'Working on it', 'Stuck', 'Done', 'review', 'pending', 'running', 'completed']
    status_id: Identifier | None = None


class BotTool(Input):
    name: Identifier
    description: Annotated[str, Field(max_length=1000)] = ''


class Register(Write):
    bot_id: Identifier
    name: Annotated[str, Field(min_length=1, max_length=120)]
    capabilities: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(default_factory=list, max_length=30)
    tools: list[BotTool] = Field(default_factory=list, max_length=100)
    availability: Availability = 'unknown'
    enabled: bool = True

    @field_validator('tools')
    @classmethod
    def unique_tools(cls, value):
        if len({tool.name for tool in value}) != len(value):
            raise ValueError('Tool names must be unique')
        return value


class BotList(Page):
    availability: Availability | None = None
    capability: Annotated[str, Field(min_length=1, max_length=120)] | None = None


class BotRef(Input):
    bot_id: Identifier


class Assign(TaskWrite):
    person_id: int | None = Field(None, gt=0)
    bot_id: Identifier | None = None


class Comment(TaskWrite):
    body: Text
    step_path: list[Identifier] = Field(default_factory=list, max_length=5)
    bot_id: Identifier | None = None


class ResultLink(Input):
    name: Annotated[str, Field(min_length=1, max_length=200)]
    url: Annotated[str, Field(min_length=1, max_length=2000)]
    kind: Literal['source', 'images', 'videos'] = 'source'


class Report(TaskWrite):
    bot_id: Identifier
    run_id: Identifier
    sequence: int = Field(ge=1)
    state: Literal['running', 'blocked', 'failed', 'succeeded']
    completion_status: Literal['Done', 'review'] = 'review'
    progress: int | None = Field(None, ge=0, le=100)
    message: Text
    tool_name: Identifier | None = None
    step_path: list[Identifier] = Field(default_factory=list, max_length=5)
    step_status: Literal['Open', 'Working on it', 'Stuck', 'Done'] | None = None
    results: list[ResultLink] = Field(default_factory=list, max_length=20)


class Activity(TaskRef, Page):
    pass


TOOLS = {
    'tm_list_tasks': (TaskList, 'Read Task Management cards by project ID, list ID, space ID, status, assignee name, bot or product style. Returns one page, lists/status choices and active people IDs. Repeat with next_cursor.'),
    'tm_get_task': (TaskRef, 'Read one Task Management card, subtasks, checklist, calculated work counts, file links, history, latest bot run and latest final report. IDs here are Task Management IDs, not legacy Task Tracker IDs.'),
    'tm_create_task': (Create, 'Create a Task Management card in the shared dashboard. Preserve request_id on retries. Optional person_id owns the task; bot_id is its executor. Sheet synchronization is reported separately.'),
    'tm_update_task': (Update, 'Edit Task Management details and bounded subtask/checklist/tag/file operations. Omitted fields stay unchanged; null clears nullable fields. Use tm_change_task_status for lifecycle changes. Never edit approval flags.'),
    'tm_change_task_status': (ChangeStatus, 'Change a Task Management status or board status. Done/completed finishes directly; review requests human review. Authenticated MCP can also reopen completed tasks. Preserve request_id on retries.'),
    'tm_register_bot': (Register, 'Register or update a Task Management bot, optionally with tools [{name, description}]. Omitted metadata is preserved; tools=[] clears its catalog. Records metadata only; does not provision a Grok Bot or grant dashboard permissions. Availability is reported, not independently verified.'),
    'tm_list_bots': (BotList, 'Read registered Task Management bots, with reported availability and last_seen. Repeat with next_cursor.'),
    'tm_get_bot': (BotRef, 'Read a registered Task Management bot, its tool catalog, work summary, assigned task IDs and active runs. Registration does not prove that an external bot is online.'),
    'tm_assign_task': (Assign, 'Set person_id or bot_id on a Task Management task. Omitted assignments are preserved; explicit null removes that assignment. Assigning a bot records work but does not launch it.'),
    'tm_add_task_comment': (Comment, 'Add a task or subtask comment, optionally attributed to its assigned registered bot. Preserve request_id on retries.'),
    'tm_report_task_progress': (Report, 'Report a bot run: begin running with sequence 1, then increment sequence for every report. Reuse request_id when retrying. Terminal runs cannot change. Optional step update and http(s) result links are stored in the same transaction. Report each tool used through tool_name; keep message focused on work outcomes, blockers and results, without registered or used tool lists. Finished runs save completion counts, unfinished work and results as a final report. On succeeded, completion_status=review requests human review (default); Done completes directly. An existing active run may submit its final report after the task was closed, without changing that decision or editing steps.'),
    'tm_get_task_activity': (Activity, 'Read paginated Task Management comments, change events, bot reports and audit history for one task. Repeat with next_cursor.'),
}
READ_TOOLS = frozenset({'tm_list_tasks', 'tm_get_task', 'tm_list_bots', 'tm_get_bot', 'tm_get_task_activity'})
TOOL_NAMES = frozenset(TOOLS)


def list_tools():
    return [{'name': name, 'description': description, 'inputSchema': model.model_json_schema(),
             'annotations': {'readOnlyHint': name in READ_TOOLS, 'destructiveHint': name == 'tm_update_task', 'idempotentHint': True}}
            for name, (model, description) in TOOLS.items()]


def resolve_principal():
    if not str(settings.DASHBOARD_MCP_TOKEN or '').strip():
        raise HTTPException(503, 'Configure DASHBOARD_MCP_TOKEN in the running backend service environment and restart that service')
    return task_mcp_principal()


def _bot(conn, bot_id, user, *, enabled=False):
    row = conn.execute('SELECT * FROM task_management_bots WHERE id = ?', (bot_id,)).fetchone()
    if not row or not is_task_mcp(user) and row['registered_by'] != user['id']:
        raise HTTPException(404, 'Bot not found for this integration')
    if enabled and not row['enabled']:
        raise HTTPException(409, 'Bot is disabled')
    return row


def _task(conn, task_id):
    row = conn.execute('SELECT * FROM designer_pipeline_items WHERE id = ?', (task_id,)).fetchone()
    if not row:
        raise HTTPException(404, 'Task not found')
    return row


def _list(conn, list_id):
    row = conn.execute('SELECT * FROM task_management_lists WHERE id = ?', (list_id,)).fetchone()
    if not row:
        raise HTTPException(404, 'List not found; use tm_list_tasks for available IDs')
    return row


def _person(person_id):
    person = task_directory.get_user(person_id)
    from auth import is_active_user
    if not person or not is_active_user(person):
        raise HTTPException(400, 'Assignee must be an active dashboard user')
    return person['name']


def _task_out(tm, conn, task_id, user, row=None):
    return {**tm._row_out(row if row is not None else tm._fetch_row(conn, task_id), tm._is_employee(user)),
            'task_id': task_id, 'task_system': 'task_management', 'url': f'/task-management?task={task_id}'}


def _read(name, args, user, tm, conn):
    if name == 'tm_get_task':
        detail = tm.get_task(args.task_id, user)
        detail['task'] = _task_out(tm, conn, args.task_id, user)
        detail['latest_report'] = next(iter(list_reports(conn, task_id=args.task_id, limit=1)['reports']), None)
        return detail
    if name == 'tm_list_tasks':
        conditions, params = ['p.connection_key = ?'], [tm._board_key(conn)]
        for field, column in [('project_id', 'p.project_id'), ('style', 'p.style'), ('bot_id', 'm.bot_id')]:
            if getattr(args, field) is not None:
                conditions.append(f'{column} = ?')
                params.append(getattr(args, field))
        if args.list_id:
            conditions.append('p.board_list = ?')
            params.append(_list(conn, args.list_id)['title'])
        if args.space_id:
            if not conn.execute('SELECT 1 FROM task_management_spaces WHERE id = ?', (args.space_id,)).fetchone():
                raise HTTPException(404, 'Space not found')
            conditions.append('p.board_list IN (SELECT title FROM task_management_lists WHERE space_id = ?)')
            params.append(args.space_id)
        if args.bot_id:
            _bot(conn, args.bot_id, user)
        if args.status:
            conditions.append("COALESCE(NULLIF(p.manual_status, ''), 'Not Started') = ?")
            status = _status(args.status)
            if status == 'review':
                conditions[-1] = "p.manual_status LIKE 'Done (Pending Approval)@%'"
            else:
                params.append(status)
        for value, column in [(args.assignee, 'p.assigned_user'), (args.search, 'p.image_label')]:
            if value:
                conditions.append(f"instr(lower(COALESCE({column}, '')), lower(?)) > 0")
                params.append(value)
        if args.cursor:
            if not args.cursor.isdecimal() or len(args.cursor) > 18:
                raise HTTPException(400, 'Invalid task cursor')
            conditions.append('p.id < ?')
            params.append(int(args.cursor))
        rows = conn.execute(tm._row_sql(conn) + ' WHERE ' + ' AND '.join(conditions) + ' ORDER BY p.id DESC LIMIT ?', (*params, args.limit + 1)).fetchall()
        tasks = [_task_out(tm, conn, row['id'], user, row) for row in rows[:args.limit]]
        for task in tasks:
            task.pop('steps', None)
            task.pop('note', None)
        return {'tasks': tasks, 'next_cursor': str(tasks[-1]['id']) if len(rows) > args.limit else None,
                'lists': [dict(r) for r in conn.execute('SELECT id,title,space_id FROM task_management_lists ORDER BY position,id')],
                'board_statuses': {r['list_id']: json.loads(r['statuses']) for r in conn.execute('SELECT * FROM task_management_board_statuses')},
                'people': [{'id': p['id'], 'name': p['name']} for p in task_directory.list_users()],
                'statuses': ['Open', 'Not Started', 'Working on it', 'Stuck', 'review', 'Done']}
    if name == 'tm_list_bots':
        where, values = (['1=1'], []) if is_task_mcp(user) else (['registered_by = ?'], [user['id']])
        if args.availability:
            where.append('availability = ?')
            values.append(args.availability)
        if args.capability:
            where.append('EXISTS (SELECT 1 FROM json_each(capabilities) WHERE value = ?)')
            values.append(args.capability)
        if args.cursor:
            where.append('id > ?')
            values.append(args.cursor)
        rows = conn.execute('SELECT * FROM task_management_bots WHERE ' + ' AND '.join(where) + ' ORDER BY id LIMIT ?', (*values, args.limit + 1)).fetchall()
        bots = [bot_out(r) for r in rows[:args.limit]]
        for bot in bots:
            bot.pop('tools')  # The full catalog is fetched only for one bot.
        return {'bots': bots, 'next_cursor': bots[-1]['id'] if len(rows) > args.limit else None}
    if name == 'tm_get_bot':
        bot = bot_out(_bot(conn, args.bot_id, user))
        assignments = [r[0] for r in conn.execute('SELECT item_id FROM task_management_item_meta WHERE bot_id = ? ORDER BY item_id DESC LIMIT 101', (args.bot_id,))]
        runs = [utc_times(r) for r in conn.execute("SELECT * FROM task_management_runs WHERE bot_id = ? AND state IN ('running','blocked') ORDER BY started_at DESC LIMIT 101", (args.bot_id,))]
        bot['assigned_task_ids'], bot['active_runs'] = assignments[:100], runs[:100]
        bot['work_summary'] = bot_work_summary(conn, args.bot_id, tm._board_key(conn))
        return {'bot': bot, 'assignments_limit': 100, 'more_assignments': len(assignments) > 100, 'more_active_runs': len(runs) > 100}
    return _activity(tm, conn, args, user)


def _activity(tm, conn, args, user):
    _task(conn, args.task_id)
    cursor = ('9999', '')
    if args.cursor:
        stamp, sep, ident = args.cursor.partition('|')
        try:
            datetime.fromisoformat(stamp.replace('Z', '+00:00'))
            if not sep or not ident:
                raise ValueError()
        except ValueError:
            raise HTTPException(400, 'Invalid activity cursor')
        cursor = (stamp, ident)
    # The UI exposes second-precision UTC; use the same precision for cursor ties.
    stamp_sql = "substr(replace(created_at,' ','T'),1,19) || '.000000'"
    entries = []
    for table, clause, prefix in [('task_management_activity', 'item_id = ? AND deleted_at IS NULL', 'a'),
                                  ('audit_logs', "resource_type = 'designer_pipeline_item' AND resource_id = ?", 'l')]:
        id_sql = f"'{prefix}' || CAST(id AS TEXT)"
        rows = conn.execute(f'SELECT * FROM {table} WHERE {clause} AND ({stamp_sql}, {id_sql}) < (?,?) ORDER BY {stamp_sql} DESC,{id_sql} DESC LIMIT ?',
                            (args.task_id if prefix == 'a' else str(args.task_id), *cursor, args.limit + 1)).fetchall()
        names = tm._user_names([row['user_id'] for row in rows]) if prefix == 'l' else {}
        for row in rows:
            entry = tm._activity_out(row, user) if prefix == 'a' else {
                'id': f"l{row['id']}", 'kind': 'history', 'body': tm._log_line(row),
                'actor': names.get(row['user_id'], 'Someone'),
                'created_at': tm._iso(row['created_at']), 'step_id': '', 'can_edit': False}
            entry['_key'] = (tm._sort_key(entry['created_at']), entry['id'])
            if entry['_key'] < cursor:
                entries.append(entry)
    task = _task(conn, args.task_id)
    if not conn.execute("SELECT 1 FROM audit_logs WHERE resource_type='designer_pipeline_item' AND resource_id=? AND action LIKE '%.create'", (str(args.task_id),)).fetchone():
        entry = {'id': 'created', 'kind': 'history', 'body': 'created this task', 'actor': tm._user_names([task['created_by']]).get(task['created_by'], 'Someone'), 'created_at': tm._iso(task['created_at']), 'step_id': '', 'can_edit': False}
        entry['_key'] = (tm._sort_key(entry['created_at']), entry['id'])
        if entry['_key'] < cursor:
            entries.append(entry)
    entries.sort(key=lambda e: e['_key'], reverse=True)
    page = entries[:args.limit]
    next_cursor = '|'.join(page[-1]['_key']) if len(entries) > args.limit else None
    for entry in page:
        entry.pop('_key')
    return {'entries': page, 'next_cursor': next_cursor}


def _status(value):
    return {'pending': 'Not Started', 'running': 'Working on it', 'completed': 'Done'}.get(value, value)


def _event(tm, conn, task_id, user, body, *, bot_id=None, run_id=None, report=None, step_path=None, kind='event'):
    cursor = conn.execute('''INSERT INTO task_management_activity
        (item_id,step_id,kind,body,actor_id,actor_name,bot_id,run_id,report_json) VALUES (?,?,?,?,?,?,?,?,?)''',
        (task_id, '/'.join(step_path or []), kind, body, user['id'], user['name'], bot_id, run_id,
         json.dumps(report, ensure_ascii=False) if report is not None else None))
    return tm._activity_out(conn.execute('SELECT * FROM task_management_activity WHERE id=?', (cursor.lastrowid,)).fetchone(), user)


def _fields(args, conn):
    values = args.model_dump(include=set(Fields.model_fields), exclude_unset=True)
    if 'title' in values and values['title'] is None:
        raise HTTPException(400, 'A task title cannot be cleared')
    changes = {}
    for field, value in values.items():
        if field == 'list_id':
            changes['board_list'] = _list(conn, value)['title'] if value else ''
        else:
            changes[{'title': 'label', 'description': 'note'}.get(field, field)] = '' if value is None else value
    return changes


def _set_status(tm, conn, task_id, status, user, status_id=None):
    status = _status(status)
    row = _task(conn, task_id)
    if status == 'review' or status == 'Done' and not is_task_mcp(user):
        status = f"{tm.pipeline.COMPLETION_PENDING_STATUS_PREFIX}{row['progress'] or 0}"
    if row['manual_status'] == 'Done' and not is_task_mcp(user):
        raise HTTPException(409, 'Completed tasks must be reopened by a person in Task Management')
    changes = {'status': status}
    if status == 'Done':
        changes['progress'] = 100
    board = conn.execute('SELECT statuses FROM task_management_board_statuses WHERE list_id IN (SELECT id FROM task_management_lists WHERE title=?)', (row['board_list'],)).fetchone()
    statuses = json.loads(board['statuses']) if board else []
    requested = 'review' if status.startswith(tm.pipeline.COMPLETION_PENDING_STATUS_PREFIX) else status

    def matches(candidate):
        base = candidate.get('base') or {'not_started': 'Open', 'active': 'Working on it', 'done': 'Done'}[candidate['group']]
        return base == requested or base == 'Open' and requested == 'Not Started'

    if status_id:
        found = next((s for s in statuses if s['id'] == status_id), None)
        if not found:
            raise HTTPException(400, 'Status ID does not belong to this task board')
        if not matches(found):
            raise HTTPException(400, 'Status does not match this board column')
    else:
        previous = conn.execute('SELECT status_id FROM task_management_item_meta WHERE item_id=?', (task_id,)).fetchone()
        matching = [s for s in statuses if matches(s)]
        chosen = next((s for s in matching if previous and s['id'] == previous['status_id']), matching[0] if matching else None)
        status_id = chosen['id'] if chosen else None
    tm.patch_task(task_id, tm.TaskPatchIn(**changes), user)
    conn.execute("INSERT INTO task_management_item_meta (item_id,status_id,updated_by) VALUES (?,?,?) ON CONFLICT(item_id) DO UPDATE SET status_id=excluded.status_id,updated_by=excluded.updated_by",
                 (task_id, status_id, user['name']))


def _write(name, args, user, tm, conn):
    if name == 'tm_register_bot':
        old = conn.execute('SELECT * FROM task_management_bots WHERE id=?', (args.bot_id,)).fetchone()
        if old and old['registered_by'] != user['id'] and not is_task_mcp(user):
            raise HTTPException(409, 'Bot ID belongs to another integration')
        capabilities = json.dumps(args.capabilities) if not old or 'capabilities' in args.model_fields_set else old['capabilities']
        tools = json.dumps([tool.model_dump() for tool in args.tools]) if not old or 'tools' in args.model_fields_set else old['tools']
        availability = args.availability if not old or 'availability' in args.model_fields_set else old['availability']
        enabled = int(args.enabled) if not old or 'enabled' in args.model_fields_set else old['enabled']
        conn.execute('''INSERT INTO task_management_bots (id,name,capabilities,availability,enabled,registered_by,tools)
            VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,capabilities=excluded.capabilities,tools=excluded.tools,
            availability=excluded.availability,enabled=excluded.enabled,updated_at=datetime('now')''',
            (args.bot_id, args.name, capabilities, availability, enabled, user['id'], tools))
        from audit import record_audit
        record_audit(user=user, action='task_management.bot.register', resource_type='task_management_bot', resource_id=args.bot_id, new_value=args.model_dump(exclude={'request_id'}), conn=conn)
        return {'bot': bot_out(_bot(conn, args.bot_id, user))}
    if name == 'tm_create_task':
        changes = _fields(args, conn)
        bot = _bot(conn, args.bot_id, user, enabled=True) if args.bot_id else None
        person = _person(args.person_id) if args.person_id else None
        board = changes.pop('board_list', None)
        if not board:
            first = conn.execute('SELECT title FROM task_management_lists ORDER BY position,id LIMIT 1').fetchone()
            board = first['title'] if first else 'TODO'
        item = tm.pipeline.create_task_item(tm.pipeline.CreateItemRequest(
            connectionKey=tm._board_key(conn), label=args.title, status='Not Started',
            style=args.style, priority=args.priority, assignedUser=person, dueDate=args.due_date,
            note=args.description, board_list=board), user, sync_sheet=False)
        task_id = item['id']
        remaining = {k: v for k, v in changes.items() if k in ('start_date','end_date','project_id')}
        if bot:
            remaining['bot_id'] = bot['id']
        if remaining:
            tm.patch_task(task_id, tm.TaskPatchIn(**remaining), user)
        return {'task': _task_out(tm, conn, task_id, user), 'sheet_synced': False,
                'sheet_sync_status': 'pending'}
    _task(conn, args.task_id)
    if name == 'tm_update_task':
        changes = _fields(args.changes, conn)
        if not changes and not args.ops:
            raise HTTPException(400, 'Provide changes or operations')
        if changes:
            tm.patch_task(args.task_id, tm.TaskPatchIn(**changes), user)
        if args.ops:
            _ops(tm, args.task_id, [op.model_dump(exclude_none=True) for op in args.ops], user)
    elif name == 'tm_change_task_status':
        _set_status(tm, conn, args.task_id, args.status, user, args.status_id)
    elif name == 'tm_assign_task':
        changes = {}
        if 'person_id' in args.model_fields_set:
            changes['assigned_user'] = _person(args.person_id) if args.person_id else ''
        if 'bot_id' in args.model_fields_set:
            if args.bot_id:
                _bot(conn, args.bot_id, user, enabled=True)
            changes['bot_id'] = args.bot_id or ''
        if not changes:
            raise HTTPException(400, 'Provide person_id or bot_id; use null to remove an assignment')
        tm.patch_task(args.task_id, tm.TaskPatchIn(**changes), user)
    elif name == 'tm_add_task_comment':
        if args.step_path:
            work_item_ops.find_step(work_item_ops.parse_steps(tm._json(_task(conn, args.task_id)['subtasks'], [])), args.step_path)
        if args.bot_id:
            _assigned_bot(conn, args.task_id, args.bot_id, user)
        return {'comment': _event(tm, conn, args.task_id, user, args.body, bot_id=args.bot_id, step_path=args.step_path, kind='comment')}
    elif name == 'tm_report_task_progress':
        return _report(tm, conn, args, user)
    return {'task': _task_out(tm, conn, args.task_id, user)}


def _ops(tm, task_id, operations, user):
    # HTTP and MCP edits keep the same limits, permission checks and asset handling.
    return tm.apply_task_ops(task_id, tm.OpsIn(ops=operations), user)


def _assigned_bot(conn, task_id, bot_id, user):
    bot = _bot(conn, bot_id, user, enabled=True)
    assigned = conn.execute('SELECT bot_id FROM task_management_item_meta WHERE item_id=?', (task_id,)).fetchone()
    if not assigned or assigned['bot_id'] != bot_id:
        raise HTTPException(409, 'Assign this bot to the task before reporting work')
    return bot


def _report(tm, conn, args, user):
    if args.state != 'succeeded' and 'completion_status' in args.model_fields_set:
        raise HTTPException(400, 'completion_status is only used for succeeded reports')
    bot = _assigned_bot(conn, args.task_id, args.bot_id, user)
    old = conn.execute('SELECT * FROM task_management_runs WHERE id=?', (args.run_id,)).fetchone()
    if old:
        if (old['task_id'], old['bot_id']) != (args.task_id, args.bot_id) or old['integration_id'] != user['id'] and not is_task_mcp(user):
            raise HTTPException(409, 'run_id belongs to another task or bot')
        if old['state'] in ('failed','succeeded'):
            raise HTTPException(409, 'This run has finished; use a new run_id for a retry')
        if args.sequence != old['sequence'] + 1:
            raise HTTPException(409, f"Expected sequence {old['sequence'] + 1}")
        if args.progress is not None and old['progress'] is not None and args.progress < old['progress']:
            raise HTTPException(409, 'Progress cannot decrease within a run')
    elif args.sequence != 1 or args.state != 'running':
        raise HTTPException(409, 'Start a new run with state=running and sequence=1')
    task = _task(conn, args.task_id)
    protected = task['manual_status'] == 'Done' or tm.pipeline._is_pending_completion_status(task['manual_status'] or '')
    terminal = args.state in ('failed', 'succeeded')
    if protected and not (old and terminal and not args.step_path):
        raise HTTPException(409, 'This task is completed or awaiting review; explicitly reopen it before reporting more work')
    if args.step_status and not args.step_path:
        raise HTTPException(400, 'step_status requires step_path')
    operations = []
    if args.step_path:
        if not args.step_status:
            raise HTTPException(400, 'step_path requires step_status')
        operations.append({'target': 'steps', 'op': 'update', 'path': args.step_path, 'value': {'status': args.step_status}})
    for result in args.results:
        # Validate URLs without fetching them; task evidence cannot initiate SSRF.
        work_item_ops._http_url(result.url)
        operations.append({'target': 'files', 'op': 'add', 'kind': result.kind, 'value': {'name': result.name, 'url': result.url}})
    if operations:
        _ops(tm, args.task_id, operations, user)
    now = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    progress = 100 if args.state == 'succeeded' else args.progress if args.progress is not None else old['progress'] if old else 0
    conn.execute('''INSERT INTO task_management_runs (id,task_id,bot_id,integration_id,state,progress,sequence,message,started_at,finished_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,progress=excluded.progress,
        sequence=excluded.sequence,message=excluded.message,finished_at=excluded.finished_at,updated_at=excluded.updated_at''',
        (args.run_id,args.task_id,args.bot_id,user['id'],args.state,progress,args.sequence,args.message,
         old['started_at'] if old else now,now if terminal else None,now))
    status = {'running': 'Working on it', 'blocked': 'Stuck', 'failed': 'Stuck', 'succeeded': args.completion_status}[args.state]
    if not protected:
        _set_status(tm, conn, args.task_id, status, user)
        tm.patch_task(args.task_id, tm.TaskPatchIn(progress=progress), user)
    conn.execute("UPDATE task_management_bots SET last_seen=?, updated_at=? WHERE id=?", (now,now,args.bot_id))
    report = args.model_dump(exclude={'request_id', 'task_id', 'bot_id', 'run_id'})
    if terminal:
        report['final_report'] = completion_snapshot(conn, args.task_id, args.run_id, args.tool_name, report['results'])
    event = _event(tm, conn, args.task_id, user, f"{bot['name']}: {args.message}", bot_id=args.bot_id, run_id=args.run_id,
                   report=report, step_path=args.step_path)
    return {'task': _task_out(tm, conn, args.task_id, user),
            'run': utc_times(conn.execute('SELECT * FROM task_management_runs WHERE id=?', (args.run_id,)).fetchone()), 'event': event}


def _sync_sheet(payload, args, user):
    from routes import task_management_routes as tm
    task_id = payload['task']['id']
    sheet_task_id = f'T-MCP-{task_id}'
    with get_db(write=True) as conn:
        conn.execute('UPDATE designer_pipeline_items SET sheet_task_id=? WHERE id=?', (sheet_task_id, task_id))
    # shortcut: Sheets append has no idempotency key; uncertain delivery needs reconciliation, not an automatic append retry.
    try:
        person = payload['task'].get('assigned_user') or ''
        sheet_row = tm.pipeline._append_task_to_sheet(sheet_task_id, person, style=payload['task'].get('style') or '', note=args.description or '')
        if sheet_row is None:
            raise ValueError('No sheet row returned')
        with get_db(write=True) as conn:
            conn.execute('UPDATE designer_pipeline_items SET sheet_row_id=? WHERE id=?', (sheet_row,task_id))
        payload['sheet_synced'] = True
        payload['sheet_sync_status'] = 'synced'
    except Exception:
        logger.warning('Task %s was created, but Sheet synchronization needs reconciliation', task_id)
        payload['sheet_sync_status'] = 'needs_reconciliation'
        payload['warning'] = 'Task saved. Google Sheet delivery is unconfirmed; reconcile before retrying sheet append.'
    with get_db(write=True) as conn:
        conn.execute('UPDATE task_management_mcp_requests SET response=? WHERE integration_id=? AND request_id=?',
                     (json.dumps(payload, ensure_ascii=False),user['id'],args.request_id))


def call_tool(name, arguments, *, user=None):
    try:
        if user is None:
            raise HTTPException(403, 'Task tools require an authenticated MCP connection')
        from auth import check_section_access
        if not check_section_access(user, 'task_management', need_edit=name not in READ_TOOLS):
            raise HTTPException(403, 'Task Management access denied')
        args = TOOLS[name][0].model_validate(arguments)
        from routes import task_management_routes as tm
        tm._ensure_schema()
        if name in READ_TOOLS:
            with get_db() as conn:
                data = _read(name, args, user, tm, conn)
            payload = {'ok': True, 'task_system': 'task_management', **data}
        else:
            fingerprint = hashlib.sha256(json.dumps({'tool': name, 'arguments': args.model_dump(exclude_unset=True)}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
            with atomic_db() as conn:
                prior = conn.execute('SELECT * FROM task_management_mcp_requests WHERE integration_id=? AND request_id=?', (user['id'], args.request_id)).fetchone()
                if prior is None and is_task_mcp(user):
                    legacy = conn.execute('SELECT * FROM task_management_mcp_requests WHERE request_id=? LIMIT 2', (args.request_id,)).fetchall()
                    if len(legacy) > 1:
                        raise HTTPException(409, 'This request_id has multiple legacy receipts; inspect the existing tasks before using a new request_id')
                    prior = legacy[0] if legacy else None
                if prior:
                    if prior['tool'] != name or prior['fingerprint'] != fingerprint:
                        raise HTTPException(409, 'request_id was already used with different inputs')
                    payload = {**json.loads(prior['response']), 'deduplicated': True}
                else:
                    data = _write(name, args, user, tm, conn)
                    if 'task' in data:
                        # Receipts keep acknowledgements small; full steps/notes are available through tm_get_task.
                        data['task'].pop('steps', None)
                        data['task'].pop('note', None)
                    payload = {'ok': True, 'task_system': 'task_management', 'request_id': args.request_id, 'deduplicated': False, **data}
                    conn.execute('INSERT INTO task_management_mcp_requests (integration_id,request_id,tool,fingerprint,response) VALUES (?,?,?,?,?)',
                                 (user['id'], args.request_id, name, fingerprint, json.dumps(payload, ensure_ascii=False)))
            if name == 'tm_create_task' and not payload['deduplicated']:
                _sync_sheet(payload, args, user)
        return {'content': [{'type': 'text', 'text': json.dumps(payload, ensure_ascii=False)}], 'isError': False}
    except ValidationError as exc:
        error = {'code': 'INVALID_ARGUMENTS', 'message': '; '.join(f"{'.'.join(map(str,e['loc']))}: {e['msg']}" for e in exc.errors(include_input=False))}
    except (HTTPException, work_item_ops.OpError) as exc:
        error = {'code': str(exc.status_code) if isinstance(exc, HTTPException) else 'INVALID_ARGUMENTS',
                 'message': str(exc.detail) if isinstance(exc, HTTPException) else str(exc)}
    except sqlite3.IntegrityError:
        error = {'code': 'CONFLICT', 'message': 'This bot ID or active run already exists; refresh before retrying'}
    except Exception:
        logger.exception('Task MCP operation failed: %s', name)
        error = {'code': 'INTERNAL_ERROR', 'message': 'Task operation failed; retry with the same request_id'}
    return {'content': [{'type': 'text', 'text': json.dumps({'ok': False, 'error': error})}], 'isError': True}
