/*
 * The Task Template's stand-in for the Task Management API. Every request the
 * page and its pop-ups make is answered here from the template's own board, in
 * the same shape the server uses, so the real components run unchanged. Each
 * change is then saved to /api/task-template/state; nothing reaches Task Management.
 */
import type { FetchArgs, FetchBaseQueryError } from "@reduxjs/toolkit/query";
import type { TaskDataSource, WorkReport } from "../../../store/taskManagementApi";
import {
  applyOpsLocally, applyPatchToTask, listName, newClientId,
  type BoardList, type BoardTask, type Me, type Op, type TaskDetail, type TaskPatch,
} from "../../task_management/model";
import { DEMO_CONNECTION, boardResponse, createDemoState, newTask, now, record, refresh, toSaved, type DemoState, type SavedState } from "./store";
import { DEFAULT_SHEET_TAG_CATALOG, type SheetTagCategory } from "../../SheetTagsPanel";

type Body = Record<string, any>;
type Request = { ids: string[]; body: Body; params: Body; state: DemoState };
class NotFound extends Error {}

const taskOf = (state: DemoState, id: string): TaskDetail => {
  const detail = state.tasks.get(Number(id));
  if (!detail) throw new NotFound("This task is not in the Task Template.");
  return detail;
};
const listOf = (state: DemoState, id: string): BoardList => {
  const list = state.lists.find((item) => item.id === id);
  if (!list) throw new NotFound("This board is not in the Task Template.");
  return list;
};
const sameTitle = (a: string | null, b: string) => (a || "").trim().toLowerCase() === b.trim().toLowerCase();
const tagCatalog = (state: DemoState, detail: TaskDetail) => ({
  exists: Boolean(state.tagCatalog), record_exists: true, tab_name: "Task Template", source_id: "task-template",
  categories: state.tagCatalog ?? DEFAULT_SHEET_TAG_CATALOG, selected_tags: detail.task.tags,
});

const PATCH_WORDS: Partial<Record<keyof TaskPatch, string>> = {
  label: "renamed the task to", status: "changed the status to", priority: "set the priority to", assigned_user: "assigned",
  due_date: "set the due date to", board_list: "moved the task to",
};

function createTask({ body, state }: Request) {
  const detail = newTask(state, {
    image_label: String(body.label), board_list: body.board_list ?? "TODO", manual_status: body.status ?? "Not Started", status_id: body.status_id ?? null,
    priority: body.priority ?? "", assigned_user: body.assignedUser ?? null, due_date: body.dueDate ?? null, note: body.note ?? null, style: body.style ?? null,
  });
  record(state, detail, "created the task.");
  refresh(detail);
  return { id: detail.task.id };
}

const ROUTES: [method: string, path: RegExp, handle: (request: Request) => unknown][] = [
  ["GET", /^task-management\/connection$/, () => ({ connection_key: DEMO_CONNECTION })],
  ["GET", /^task-management\/board$/, ({ state }) => boardResponse(state)],

  // ---- tasks
  ["GET", /^task-management\/tasks\/(\d+)$/, ({ ids, state }) => taskOf(state, ids[0])],
  ["POST", /^task-management\/tasks$/, createTask],
  ["POST", /^v1\/designer\/pipeline\/items$/, createTask],
  ["PATCH", /^task-management\/tasks\/(\d+)$/, ({ ids, body, state }) => {
    const detail = taskOf(state, ids[0]);
    detail.task = applyPatchToTask(detail.task, body as TaskPatch);
    const events = (Object.keys(body) as (keyof TaskPatch)[]).filter((key) => PATCH_WORDS[key])
      .map((key) => record(state, detail, `${PATCH_WORDS[key]} ${key === "board_list" ? listName(String(body[key])) : body[key] || "none"}.`));
    return { task: refresh(detail), events };
  }],
  ["DELETE", /^task-management\/tasks\/(\d+)$/, ({ ids, state }) => ({ ok: state.tasks.delete(Number(ids[0])) })],
  ["POST", /^task-management\/tasks\/(\d+)\/ops$/, ({ ids, body, state }) => {
    const detail = taskOf(state, ids[0]);
    const ops = body.ops as Op[];
    const next = applyOpsLocally({ steps: detail.steps, checklist: detail.checklist, tags: detail.task.tags, files: detail.files, approvals: detail.approvals }, ops);
    Object.assign(detail, { steps: next.steps, checklist: next.checklist, files: next.files, approvals: next.approvals });
    detail.task.tags = next.tags;
    const events = [record(state, detail, `updated the ${[...new Set(ops.map((op) => (op.target === "steps" ? "subtasks" : op.target)))].join(" and ")}.`)];
    return { task: refresh(detail), steps: detail.steps, checklist: detail.checklist, tags: detail.task.tags, files: detail.files, approvals: detail.approvals, events };
  }],
  ["POST", /^task-management\/tasks\/(\d+)\/duplicate$/, ({ ids, body, state }) => {
    const source = taskOf(state, ids[0]);
    const keep = body.options ?? {};
    const copy = newTask(state, {
      ...source.task, image_label: String(body.label), board_list: body.board_list,
      ...(keep.assignees ? {} : { assigned_user: null }), ...(keep.priority ? {} : { priority: "", priority_id: null }), ...(keep.tags ? {} : { tags: [] }),
      ...(keep.due_date ? {} : { due_date: null }), ...(keep.dates ? {} : { start_date: null, end_date: null }), ...(keep.description ? {} : { note: null }),
      ...(keep.status ? {} : { manual_status: "Not Started", status_id: null }), sort_key: undefined, created_at: now(), updated_at: now(),
    });
    if (keep.subtasks) copy.steps = structuredClone(source.steps);
    if (keep.checklists) copy.checklist = source.checklist.map((item) => ({ ...item, id: newClientId("c"), done: keep.keep_checked ? item.done : false }));
    if (keep.attachments) copy.files = structuredClone(source.files);
    record(state, copy, `duplicated this task from “${source.task.image_label}”.`);
    refresh(copy);
    return { id: copy.task.id };
  }],
  ["PUT", /^task-management\/tasks\/(\d+)\/position$/, ({ ids, body, state }) => { taskOf(state, ids[0]).task.sort_key = Number(body.position); return { ok: true }; }],
  ["PUT", /^task-management\/tasks\/(\d+)\/board-status$/, ({ ids, body, state }) => {
    const detail = taskOf(state, ids[0]);
    Object.assign(detail.task, { status_id: body.status_id, manual_status: body.status });
    record(state, detail, `changed the status to ${body.status}.`);
    return { task: refresh(detail) };
  }],
  ["PUT", /^task-management\/tasks\/(\d+)\/board-priority$/, ({ ids, body, state }) => {
    const detail = taskOf(state, ids[0]);
    Object.assign(detail.task, { priority_id: body.priority_id, priority: body.priority });
    return { task: refresh(detail) };
  }],
  // The pop-up's Tags tab: one tag list for the whole template (Task Management keeps it in a sheet); the picks are the task's tags.
  ["GET", /^task-management\/tasks\/(\d+)\/tag-catalog$/, ({ ids, state }) => tagCatalog(state, taskOf(state, ids[0]))],
  ["PUT", /^task-management\/tasks\/(\d+)\/tag-catalog$/, ({ ids, body, state }) => {
    const detail = taskOf(state, ids[0]);
    state.tagCatalog = body.categories as SheetTagCategory[];
    detail.task.tags = (body.selected_tags as string[]) ?? [];
    record(state, detail, "updated the tags.");
    refresh(detail);
    return tagCatalog(state, detail);
  }],

  // ---- comments
  ["POST", /^task-management\/tasks\/(\d+)\/comments$/, ({ ids, body, state }) =>
    record(state, taskOf(state, ids[0]), String(body.body), { kind: "comment", step_id: body.step_id ?? "", can_edit: true })],
  ["PATCH", /^task-management\/comments\/(\d+)$/, ({ ids, body, state }) => {
    const entry = state.activity.find((item) => item.id === `a${ids[0]}`);
    if (!entry) throw new NotFound("This comment is not in the Task Template.");
    return Object.assign(entry, { body: String(body.body), edited_at: now() });
  }],
  ["DELETE", /^task-management\/comments\/(\d+)$/, ({ ids, state }) => {
    const id = `a${ids[0]}`;
    state.activity = state.activity.filter((item) => item.id !== id);
    state.tasks.forEach((detail) => { detail.activity = detail.activity.filter((item) => item.id !== id); });
    return { ok: true };
  }],

  // ---- work reports (the pop-up's Report tab)
  ["GET", /^task-management\/tasks\/(\d+)\/work-reports$/, ({ ids, state }) => ({ reports: state.workReports.get(Number(ids[0])) ?? [], can_manage: true })],
  ["POST", /^task-management\/tasks\/(\d+)\/work-reports$/, ({ ids, body, state }) => {
    const item_id = taskOf(state, ids[0]).task.id;
    const report = { ...body, id: state.nextId++, item_id, actor_id: state.me.id, actor_name: state.me.name, created_at: now(), mine: true } as WorkReport;
    state.workReports.set(item_id, [report, ...(state.workReports.get(item_id) ?? [])]);
    return report;
  }],
  ["DELETE", /^task-management\/work-reports\/(\d+)$/, ({ ids, state }) => {
    state.workReports.forEach((reports, task) => state.workReports.set(task, reports.filter((report) => report.id !== Number(ids[0]))));
    return { ok: true };
  }],

  // ---- boards (lists)
  ["POST", /^task-management\/lists$/, ({ body, state }) => {
    // Replaces every list at once; a list's icon is not part of this call, so it is kept.
    const sent = body as unknown as BoardList[];
    // As on the server: a new board (not an added group) starts with no columns.
    sent.filter((list) => !list.is_group && !state.lists.some((old) => old.id === list.id)).forEach((list) => { state.boardStatuses[list.id] = []; });
    state.lists = sent.map((list, position) => ({ ...state.lists.find((old) => old.id === list.id), ...list, position }));
    return state.lists;
  }],
  ["PUT", /^task-management\/lists\/rename$/, ({ body, state }) => {
    state.lists.forEach((list) => { if (sameTitle(list.title, body.oldTitle)) list.title = body.newTitle; });
    state.tasks.forEach((detail) => { if (sameTitle(detail.task.board_list, body.oldTitle)) detail.task.board_list = body.newTitle; });
    return { ok: true };
  }],
  ["DELETE", /^task-management\/lists\/([^/]+)$/, ({ ids, state }) => {
    const list = listOf(state, ids[0]);
    state.lists = state.lists.filter((item) => item.id !== list.id);
    state.tasks.forEach((detail) => { if (sameTitle(detail.task.board_list, list.title)) detail.task.board_list = "TODO"; });
    return { ok: true };
  }],
  ["PUT", /^task-management\/lists\/([^/]+)\/statuses$/, ({ ids, body, state }) => {
    const id = listOf(state, ids[0]).id;
    if (body.defaults) delete state.boardStatuses[id]; else state.boardStatuses[id] = body.statuses; // [] = no columns yet
    return { ok: true };
  }],
  ["PUT", /^task-management\/lists\/([^/]+)\/priorities$/, ({ ids, body, state }) => { state.boardPriorities[listOf(state, ids[0]).id] = body.priorities; return { ok: true }; }],
  ["PUT", /^task-management\/lists\/([^/]+)\/look$/, ({ ids, body, state }) => { Object.assign(listOf(state, ids[0]), { icon: body.icon, icon_color: body.color }); return { ok: true }; }],
  ["PUT", /^task-management\/lists\/([^/]+)\/space$/, ({ ids, body, state }) => {
    Object.assign(listOf(state, ids[0]), { space_id: body.space_id, folder_id: body.space_id ? body.folder_id ?? null : null });
    return { ok: true };
  }],

  // ---- spaces and folders
  ["POST", /^task-management\/spaces$/, ({ body, state }) => {
    const id = newClientId("space-");
    state.spaces.push({ id, title: String(body.title), color: body.color ?? "#7B68EE", position: state.spaces.length });
    return { id };
  }],
  ["PATCH", /^task-management\/spaces\/([^/]+)$/, ({ ids, body, state }) => {
    const space = state.spaces.find((item) => item.id === ids[0]);
    if (space) Object.assign(space, body.title ? { title: body.title } : {}, body.color ? { color: body.color } : {});
    return { ok: true };
  }],
  ["DELETE", /^task-management\/spaces\/([^/]+)$/, ({ ids, state }) => {
    state.spaces = state.spaces.filter((item) => item.id !== ids[0]);
    state.folders = state.folders.filter((item) => item.space_id !== ids[0]);
    state.lists.forEach((list) => { if (list.space_id === ids[0]) Object.assign(list, { space_id: null, folder_id: null }); });
    return { ok: true };
  }],
  ["POST", /^task-management\/folders$/, ({ body, state }) => {
    const id = newClientId("folder-");
    state.folders.push({ id, space_id: body.space_id, title: String(body.title), position: state.folders.length });
    return { id };
  }],
  ["PATCH", /^task-management\/folders\/([^/]+)$/, ({ ids, body, state }) => {
    const folder = state.folders.find((item) => item.id === ids[0]);
    if (folder) folder.title = String(body.title);
    return { ok: true };
  }],
  ["DELETE", /^task-management\/folders\/([^/]+)$/, ({ ids, state }) => {
    state.folders = state.folders.filter((item) => item.id !== ids[0]);
    state.lists.forEach((list) => { if (list.folder_id === ids[0]) list.folder_id = null; });
    return { ok: true };
  }],
  ["PUT", /^task-management\/status-labels$/, ({ body, state }) => {
    const labels = { ...state.statusLabels[body.scope] };
    if (String(body.label).trim()) labels[body.status] = String(body.label).trim(); else delete labels[body.status];
    state.statusLabels[body.scope] = labels;
    return { ok: true };
  }],

  // ---- Activity tab; the demo board has no bots, so their feeds are empty
  ["GET", /^task-management\/activity$/, ({ params, state }) => {
    const inScope = (task: BoardTask | undefined) => {
      if (!params.listId && !params.spaceId) return true;
      const list = state.lists.find((item) => sameTitle(task?.board_list ?? null, item.title));
      return params.listId ? list?.id === params.listId : list?.space_id === params.spaceId;
    };
    return { entries: state.activity.filter((entry) => inScope(state.tasks.get(entry.item_id ?? -1)?.task)), next_before: null };
  }],
  ["GET", /^task-management\/reports$/, () => ({ reports: [], next_cursor: null })],
  ["GET", /^task-management\/tools-used$/, () => ({ tools: [] })],
];

export type TemplateApi = (args: FetchArgs) => Promise<{ data: unknown } | { error: FetchBaseQueryError }>;
type Saved = { version: number; unchanged?: boolean; state?: SavedState | null; me?: Me; users?: string[] };

/** Answer one request from the board in memory. */
function answer(state: DemoState, { url, method = "GET", body, params }: FetchArgs): unknown {
  const path = url.replace(/^\/+/, "");
  for (const [verb, pattern, handle] of ROUTES) {
    const match = verb === method ? pattern.exec(path) : null;
    if (match) return structuredClone(handle({ ids: match.slice(1).map(decodeURIComponent), body: (body ?? {}) as Body, params: (params ?? {}) as Body, state }));
  }
  throw new NotFound("This action is not part of the Task Template.");
}

/**
 * The template's saved board. Requests run one at a time. A change is made here, then the
 * whole board is saved before the page hears back, so a failed save shows as an error and the saved board is loaded again:
 * the page never shows work that was not saved. If someone else saved first, their board is
 * loaded and the change is made again on top of it. The 20 s board refresh picks up their saves.
 */
export function createDemoServer(api: TemplateApi): TaskDataSource {
  let state: DemoState | null = null;
  let version = 0;
  let me: Me;
  let people: string[] = [];

  const load = async (since?: number) => {
    const result = await api({ url: "task-template/state", params: since === undefined ? undefined : { version: since } });
    if ("error" in result) throw result.error;
    const saved = result.data as Saved;
    if (saved.me) { me = saved.me; people = saved.users ?? []; }
    if (!saved.unchanged) state = createDemoState(me, people, saved.state);
    version = saved.version;
  };
  const save = (board: DemoState) => api({ url: "task-template/state", method: "PUT", body: { state: toSaved(board), version } });

  async function serve(args: FetchArgs): Promise<{ data: unknown } | { error: FetchBaseQueryError }> {
    if (!state) await load();
    if ((args.method ?? "GET") === "GET") {
      if (/^\/*task-management\/board$/.test(args.url)) await load(version);
      return { data: answer(state!, args) };
    }
    let data = answer(state!, args);
    let result = await save(state!);
    if ("error" in result && result.error.status === 409) {
      await load();
      data = answer(state!, args);
      result = await save(state!);
    }
    if ("error" in result) {
      state = null; // not saved: the next request loads the saved board again
      return result;
    }
    version = (result.data as { version: number }).version;
    return { data };
  }

  let queue: Promise<unknown> = Promise.resolve();
  return (args) => {
    const job = queue.then(() => serve(args)).catch((error): { error: FetchBaseQueryError } => {
      if (error instanceof NotFound) return { error: { status: 404, data: { detail: error.message } } };
      if (error && typeof error === "object" && "status" in error) return { error: error as FetchBaseQueryError };
      throw error;
    });
    queue = job.catch(() => undefined);
    return job;
  };
}
