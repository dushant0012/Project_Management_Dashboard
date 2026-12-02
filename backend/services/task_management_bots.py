"""Bot metadata alongside the existing Task Management cards and activity."""
import json
import re
from datetime import datetime

from fastapi import HTTPException
from services import work_item_ops as ops

_TOOL_JSON = "CASE WHEN json_valid(report_json) THEN report_json ELSE '{}' END"
_TOOL_NAME = f"json_extract({_TOOL_JSON}, '$.tool_name')"
_TOOL_USAGE = f"deleted_at IS NULL AND bot_id IS NOT NULL AND json_type({_TOOL_JSON}, '$.tool_name')='text' AND trim({_TOOL_NAME})<>''"
_TOOL_LIST_PARAGRAPH = re.compile(
    r'^(?:(?:Registered|Available) tools|Tools (?:used(?: this run)?|reported))\s*:'
    r'|^Bot registration:.*\bhas\s+\d+\s+tools?\s*\(', re.IGNORECASE | re.DOTALL)


def _json(raw, default):
    try:
        value = json.loads(raw or '')
        return value if isinstance(value, type(default)) else default
    except (TypeError, ValueError):
        return default


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS task_management_bots (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, capabilities TEXT NOT NULL DEFAULT '[]',
        availability TEXT NOT NULL DEFAULT 'unknown', enabled INTEGER NOT NULL DEFAULT 1,
        registered_by INTEGER NOT NULL, last_seen TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (availability IN ('available','busy','offline','unknown')))
    """)
    if 'tools' not in {r[1] for r in conn.execute('PRAGMA table_info(task_management_bots)')}:
        conn.execute("ALTER TABLE task_management_bots ADD COLUMN tools TEXT NOT NULL DEFAULT '[]'")
    conn.execute("""CREATE TABLE IF NOT EXISTS task_management_runs (
        id TEXT PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES designer_pipeline_items(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES task_management_bots(id), integration_id INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('running','blocked','failed','succeeded')),
        progress INTEGER CHECK (progress BETWEEN 0 AND 100), sequence INTEGER NOT NULL,
        message TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, updated_at TEXT NOT NULL)
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_runs_task ON task_management_runs(task_id, started_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_runs_bot ON task_management_runs(bot_id, state)")
    conn.execute("""CREATE UNIQUE INDEX IF NOT EXISTS idx_tm_run_active ON task_management_runs(task_id)
                    WHERE state IN ('running','blocked')""")
    conn.execute("""CREATE TABLE IF NOT EXISTS task_management_mcp_requests (
        integration_id INTEGER NOT NULL, request_id TEXT NOT NULL, tool TEXT NOT NULL,
        fingerprint TEXT NOT NULL, response TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (integration_id, request_id))""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_mcp_request_id ON task_management_mcp_requests(request_id)")
    if 'bot_id' not in {r[1] for r in conn.execute('PRAGMA table_info(task_management_item_meta)')}:
        conn.execute("ALTER TABLE task_management_item_meta ADD COLUMN bot_id TEXT")
    columns = {r[1] for r in conn.execute('PRAGMA table_info(task_management_activity)')}
    for name in ('bot_id', 'run_id', 'report_json'):
        if name not in columns:
            conn.execute(f"ALTER TABLE task_management_activity ADD COLUMN {name} TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_meta_bot ON task_management_item_meta(bot_id, item_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_activity_run ON task_management_activity(run_id, id)")
    conn.execute(f"CREATE INDEX IF NOT EXISTS idx_tm_activity_tool_usage ON task_management_activity(bot_id,{_TOOL_NAME},item_id) WHERE {_TOOL_USAGE}")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tm_items_project ON designer_pipeline_items(connection_key, project_id, id)")


def bot_out(row):
    tools = _json(row['tools'], [])
    return {**utc_times(row), 'capabilities': _json(row['capabilities'], []), 'tools': tools,
            'tools_count': len(tools), 'enabled': bool(row['enabled'])}


def used_tool_counts(conn, bot_id=None):
    return {row['bot_id']: row['count'] for row in conn.execute(
        f'''SELECT bot_id,COUNT(DISTINCT {_TOOL_NAME}) AS count FROM task_management_activity
            WHERE {_TOOL_USAGE}''' + (' AND bot_id=?' if bot_id is not None else '') + ' GROUP BY bot_id',
        (bot_id,) if bot_id is not None else ())}


def list_used_tools(conn, *, bot_id=None, task_id=None):
    if (bot_id is None) == (task_id is None):
        raise HTTPException(400, 'Choose one bot_id or task_id')
    column, value = ('bot_id', bot_id) if bot_id is not None else ('item_id', task_id)
    rows = conn.execute(f'''SELECT DISTINCT bot_id,{_TOOL_NAME} AS name,b.tools
        FROM task_management_activity LEFT JOIN task_management_bots b ON b.id=bot_id
        WHERE {_TOOL_USAGE} AND {column}=?''', (value,))
    catalogs, tools = {}, {}
    for row in rows:
        if row['bot_id'] not in catalogs:
            catalogs[row['bot_id']] = {tool['name']: tool.get('description', '')
                for tool in _json(row['tools'], []) if isinstance(tool, dict) and isinstance(tool.get('name'), str)}
        name = row['name']
        tools.setdefault(name, {'name': name, 'description': catalogs[row['bot_id']].get(name, '')})
    return sorted(tools.values(), key=lambda tool: tool['name'])


def report_summary(message):
    # shortcut: hide only labelled legacy tool lists; use a separate summary input if bot formats vary.
    return '\n\n'.join(paragraph.strip() for paragraph in re.split(r'\r?\n[ \t]*\r?\n', message)
                       if paragraph.strip() and not _TOOL_LIST_PARAGRAPH.match(paragraph.strip()))


def bot_work_summary(conn, bot_id, connection_key):
    summary = {'tasks_total': 0, 'tasks_done': 0, 'steps_total': 0, 'steps_done': 0,
               'checklist_total': 0, 'checklist_done': 0}
    rows = conn.execute('''SELECT p.subtasks,p.manual_status,m.checklist FROM designer_pipeline_items p
                JOIN task_management_item_meta m ON m.item_id=p.id
                WHERE m.bot_id=? AND p.connection_key=?''', (bot_id, connection_key))
    for row in rows:
        summary['tasks_total'] += 1
        summary['tasks_done'] += row['manual_status'] == 'Done'
        counts = ops.count_work(ops.parse_steps(_json(row['subtasks'], [])),
                                ops.parse_checklist(_json(row['checklist'], [])))
        for key, value in counts.items():
            summary[key] += value
    return summary


def completion_snapshot(conn, task_id, run_id, tool_name, results):
    row = conn.execute('''SELECT p.subtasks,m.checklist FROM designer_pipeline_items p
                          LEFT JOIN task_management_item_meta m ON m.item_id=p.id WHERE p.id=?''', (task_id,)).fetchone()
    steps = ops.parse_steps(_json(row['subtasks'], []))
    checklist = ops.parse_checklist(_json(row['checklist'], []))
    counts = ops.count_work(steps, checklist)
    unfinished = []

    def collect(nodes, ticks):
        for tick in ops.parse_checklist(ticks):
            if not tick['done'] and len(unfinished) < 50:
                unfinished.append({'kind': 'checklist', 'text': tick['text']})
        for step in nodes:
            if ops.step_status(step) != 'Done' and len(unfinished) < 50:
                unfinished.append({'kind': 'subtask', 'text': step['text']})
            collect(step.get('subtasks') or [], step.get('checklist') or [])

    collect(steps, checklist)
    tools = {r[0] for r in conn.execute('''SELECT DISTINCT json_extract(report_json,'$.tool_name')
              FROM task_management_activity WHERE run_id=? AND json_valid(report_json)
              AND json_extract(report_json,'$.tool_name') IS NOT NULL LIMIT 100''', (run_id,))}
    if tool_name:
        tools.add(tool_name)
    remaining = counts['steps_total'] - counts['steps_done'] + counts['checklist_total'] - counts['checklist_done']
    return {'counts': counts, 'unfinished': unfinished, 'unfinished_truncated': remaining > len(unfinished),
            'tools_used': sorted(tools), 'results': results}


def list_reports(conn, *, bot_id=None, task_id=None, cursor=None, limit=20):
    if (bot_id is None) == (task_id is None):
        raise HTTPException(400, 'Choose one bot_id or task_id')
    where, values = ["r.state IN ('succeeded','failed')"], []
    for column, value in [('r.bot_id', bot_id), ('r.task_id', task_id)]:
        if value is not None:
            where.append(column + '=?')
            values.append(value)
    if cursor is not None:
        if not cursor.isdecimal() or len(cursor) > 18 or int(cursor) < 1:
            raise HTTPException(400, 'Invalid report cursor')
        where.append('r.rowid < ?')
        values.append(int(cursor))
    rows = conn.execute('''SELECT r.rowid AS position,r.*,p.image_label AS task_title,
                p.manual_status AS task_status,b.name AS bot_name,a.report_json
                FROM task_management_runs r
                JOIN designer_pipeline_items p ON p.id=r.task_id
                JOIN task_management_bots b ON b.id=r.bot_id
                LEFT JOIN task_management_activity a ON a.id=(
                    SELECT id FROM task_management_activity WHERE run_id=r.id AND deleted_at IS NULL
                    AND report_json IS NOT NULL ORDER BY id DESC LIMIT 1)
                WHERE ''' + ' AND '.join(where) + ' ORDER BY r.rowid DESC LIMIT ?', (*values, limit + 1)).fetchall()
    reports = []
    for row in rows[:limit]:
        report = utc_times(row)
        report['summary'] = report_summary(report['message'])
        detail = _json(report.pop('report_json'), {})
        snapshot = detail.get('final_report') or {}
        report.update(counts=snapshot.get('counts'), unfinished=snapshot.get('unfinished', []),
                      unfinished_truncated=snapshot.get('unfinished_truncated', False),
                      tools_used=snapshot.get('tools_used', []), results=snapshot.get('results', detail.get('results', [])))
        report.pop('position')
        report.pop('integration_id')
        report['elapsed_seconds'] = max(0, int((datetime.fromisoformat(report['finished_at']) -
                                             datetime.fromisoformat(report['started_at'])).total_seconds())) if report['finished_at'] and report['started_at'] else None
        reports.append(report)
    return {'reports': reports, 'next_cursor': str(rows[limit - 1]['position']) if len(rows) > limit else None}


def utc_times(row):
    result = dict(row)
    for field in ('created_at', 'updated_at', 'last_seen', 'started_at', 'finished_at'):
        if field in result:
            result[field] = str(result[field]).replace(' ', 'T')[:19] + 'Z' if result[field] else None
    return result
