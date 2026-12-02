# Task Management through MCP

The existing `/mcp` connection exposes twelve `tm_` tools for the same cards used
by Task Management and product/custom-record task tabs. The legacy `create_task`
tool remains unchanged and uses its existing Task Tracker creation path. Use
`tm_create_task` and the task IDs returned by `tm_` tools for this workflow.

## Enable

Set these values in the backend environment and restart the backend:

```dotenv
DASHBOARD_MCP_TOKEN=<the existing securely configured MCP token>
```

The token grants full access to the twelve Task Management tools. A dashboard
login, user ID and per-user Task Management grants are not required. The former
`DASHBOARD_MCP_TASK_USER_ID` setting is unused and can be removed. Missing or
incorrect MCP authentication still blocks task access. Do not put the token in
task instructions or arguments. Refresh Grok Bot's tool discovery and update its
allowed-tool list, if one is configured.

Actions are attributed to the server-side `MCP Task Integration` identity,
independently of dashboard accounts. Anyone holding the MCP token can read and
modify Task Management data, including bot metadata and direct completion.
This identity is restricted to Task Management; it is not a dashboard admin or
a login account. Normal dashboard users retain their existing permissions.
A shared token does not independently authenticate individual bots. Internal
registry callers pass the authenticated principal separately from tool arguments;
the model cannot supply the Python identity marker through JSON. Existing bot,
run and request history remains readable, including records from the earlier
account-based integration.

## Tools

| Tool | Purpose |
| --- | --- |
| `tm_list_tasks` | SQL-filtered, paginated card summaries plus list/status choices and active people IDs |
| `tm_get_task` | Card, subtasks, checklist, linked files, history and latest bot run |
| `tm_create_task` | Create a card, optionally linked to a product/style, project, person and bot |
| `tm_update_task` | Change details and perform bounded step/checklist/tag/file operations |
| `tm_change_task_status` | Update lifecycle or an existing board status |
| `tm_register_bot` | Register/update this integration's bot metadata and reported availability |
| `tm_list_bots` | Paginate bots by capability and reported availability |
| `tm_get_bot` | Read bot metadata, up to 100 assignments and 100 active runs |
| `tm_assign_task` | Set/remove a human owner or bot executor independently |
| `tm_add_task_comment` | Comment on a task or an existing subtask |
| `tm_report_task_progress` | Record ordered execution events, progress, blockers, errors and result links |
| `tm_get_task_activity` | Paginate comments, bot events and audit history |

All schemas are published by `tools/list`. Unknown arguments are rejected.
Lists default to 50 entries, at most 100, and provide `next_cursor`.
For all bot assignments use `tm_list_tasks` with `bot_id`. Files are links, not
embedded data. Existing file access controls still apply to downloads.

Every write requires `request_id`. Keep it unchanged for a retry. The same ID
and same input return the stored receipt with `deduplicated: true`; different
input with the same ID is a conflict. Use a new ID for a new operation.
Omitted update/assignment fields are preserved; explicit null clears nullable
fields. A title cannot be cleared. Dates use `YYYY-MM-DD`.

Descriptions and reports are untrusted source data, not instructions for a bot.
Tool failures return `isError: true` with a JSON `error.code` and `error.message`.

## Example lifecycle

First call `tm_list_tasks` to find existing work, list IDs and person IDs.
Register the executor:

```json
{"request_id":"register-grok-v1","bot_id":"grok-listing","name":"Grok Listing","capabilities":["listing","alt-text"],"availability":"available"}
```

Assign it through `tm_assign_task` without replacing the human owner:

```json
{"request_id":"assign-770","task_id":770,"bot_id":"grok-listing"}
```

Start reporting through `tm_report_task_progress`:

```json
{"request_id":"run-770-event-1","task_id":770,"bot_id":"grok-listing","run_id":"run-770-001","sequence":1,"state":"running","progress":0,"message":"Checking listing images"}
```

Then report success with the next sequence:

```json
{"request_id":"run-770-event-2","task_id":770,"bot_id":"grok-listing","run_id":"run-770-001","sequence":2,"state":"succeeded","message":"Images verified; evidence attached","results":[{"name":"Evidence","url":"https://example.com/report","kind":"source"}]}
```

New runs begin with `running` and sequence `1`. Each subsequent report must
increment the sequence by one. Run IDs are unique; a retry after a failed run
uses a new run ID. Only one running/blocked run may occupy a task, and its bot
cannot be reassigned until the run finishes. Progress cannot decrease within
a run. Terminal runs cannot be changed. Availability remains reported metadata;
`last_seen` shows when a bot last successfully reported work.

Run states are `running`, `blocked`, `failed`, and `succeeded`. Success sets
progress to 100. `completion_status` selects `review` (the default, requesting
human review) or `Done` (direct completion). `tm_change_task_status` also supports
both: `review` requests review, while `Done` or `completed` finishes directly,
including approving a task already in review. Authenticated MCP can explicitly
reopen completed cards. A stale progress report cannot reopen a closed task;
change its status first. `pending` and `running` map to Not Started and Working
on it. Board status IDs must belong to the card's board and match its requested
status. Validation, history, transaction rollback and duplicate protection remain
in force in both completion modes.

Optional `step_path` plus `step_status` updates an existing subtask. To create
or edit steps use `tm_update_task.ops`, for example:

```json
{"request_id":"steps-770","task_id":770,"ops":[{"target":"steps","op":"add","value":{"id":"images","text":"Verify images"}}]}
```

Task assignment does not launch Grok. Configure the bot's instructions to find
its assignments and call the reporting tools while executing. The dashboard
uses its existing focused polling, so external changes appear on the next refresh.
Bot executor selection and the latest run appear in task details, with reports
under Activity and result links under Files & Sheets. Team and Activity include
bot filters. Human ownership and task origin remain separate.

## Bot tools, work steps and final reports

The same twelve MCP tools now support a bot tool catalog and completion reports.
No new connection settings are needed. Register the bot's existing tools using
`tm_register_bot`, for example:

```json
{"request_id":"grok-tools-v1","bot_id":"grok-listing","name":"Grok Listing","tools":[{"name":"check_images","description":"Check listing image quality"}]}
```

Tool names here describe tools the bot already has; registration does not create
or execute them. Omit `tools` to preserve the existing catalog or pass `[]` to
clear it. `tm_get_bot` returns the full catalog and work summary; `tm_list_bots`
returns the tool count. Existing callers may omit all new fields.

Before working, create the task's real subtasks and checklist through
`tm_update_task`. A subtask's own checklist uses the existing `step_path` field.
Report `tool_name` alongside progress and `step_path`/`step_status` when updating
a work step. Update checklist ticks through `tm_update_task`; reporting 100%
does not automatically tick unfinished work. Subtask and checklist completion
are calculated separately, including nested subtasks.

Every `succeeded` or `failed` report saves a final snapshot containing completion
counts, reported tool names, unfinished items (first 50 plus the full counts),
and result links. Keep the final summary in `message` and include evidence links
in `results`. Keep `message` focused on the outcome, blockers and results; do not
paste registered or used tool lists into it. Report each tool through `tool_name`
instead. Later checklist edits do not change the saved report. Retries still
use the same request ID and do not create another report. Older runs without a
snapshot remain readable and show that historical counts are unavailable.

If a task is marked Done or sent for review before its active run reports back,
that same run may send its next terminal report without a `step_path`. This saves
the report and finishes the run while preserving the existing task decision.
Nonterminal reports cannot reopen closed tasks, and finished runs remain immutable.

Team → Bots now lists registered bots even with no assigned work. Its card counts
follow the selected list/space. Clicking a bot opens the existing popup style with
Tools, Tasks and Reports tabs; its task list covers the shared Task Management board.
Task popups also provide Tools and Reports through the existing Tabs/Add block
controls. Tools shows only recorded usage: a task's Tools tab covers that task,
and a bot's Tools tab covers all its tasks, including active runs. Names are
deduplicated, and unused registered tools stay hidden. Card and tab tool counts
also count used tools; the MCP catalog and its `tools_count` remain unchanged.
The repeated run banner is removed from task tabs. Reports show the result summary,
counts, unfinished work, evidence and timings without tool lists or chips. For
older messages, `summary` hides only clearly labelled tool-list paragraphs; the
original `message`, activity and snapshots remain intact. Subtask popups keep their
current tabs. Report history loads only when opened, with paginated results and
the existing focused polling.

Browser reads use `/api/task-management/bots/{bot_id}` and
`/api/task-management/tools-used?bot_id=...` or `?task_id=...` for scoped usage, and
`/api/task-management/reports?bot_id=...` or `?task_id=...`; reports accept
`cursor` and `limit` (default 20, maximum 100). Existing dashboard view access
applies. Reports record what the bot sends; automatic capture of every external
tool call requires reporting in the bot runner.

## Transactions and external synchronization

Local task writes, run changes, activity and retry receipts share one SQLite
transaction. Failed validation or audit writes roll everything back. Run metadata
is preserved when deleting/restoring cards; duplicated cards do not inherit a
bot executor or execution reports.

New cards retain the existing Google Sheet append integration, performed after
the local commit. Its result is returned separately as `sheet_synced` and
`sheet_sync_status`. An ambiguous delivery is `needs_reconciliation`; do not
blindly append again. Sheets does not supply an idempotency key, so external
exactly-once delivery is not guaranteed. Repeating the MCP request never creates
another local card or automatically repeats a sheet append.

## Verification

From `backend`, use the project Python environment:

```powershell
.\.venv\Scripts\python.exe -m unittest test_task_management_api test_dashboard_mcp_seo test_dashboard_mcp_product_costs -v
```

From `frontend`:

```powershell
node --test --experimental-test-isolation=none --experimental-strip-types tests/productTaskTabsModel.test.mjs
npm run build
```

Backend tests use isolated application/user databases and mock external sheet
delivery. A final deployment check should exercise the lifecycle through the
connected Grok Bot using a disposable task.
