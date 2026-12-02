/*
 * Task Management data model: the shapes the API returns and the pure rules
 * the page applies to them. No runtime imports, so `node --test` can load this
 * file directly (frontend/tests/taskManagementModel.test.mjs).
 *
 * The op functions mirror backend/services/work_item_ops.py so an edit shows
 * on screen at once; the server's answer then replaces the local copy, so the
 * server stays the only source of truth.
 */

export type StepStatus = "Open" | "Working on it" | "Stuck" | "Done";
export const STEP_STATUSES: readonly StepStatus[] = ["Open", "Working on it", "Stuck", "Done"];
export const STEP_PRIORITIES = ["Urgent", "High", "Medium", "Low"] as const;
export const APPROVAL_STATUSES = ["Pending", "Approved", "Changes Requested", "Rejected"] as const;
export type AssetKind = "source" | "images" | "videos";

export type StepSummary = {
  id: string; text: string; done: boolean; status: StepStatus;
  assignee: string | null; priority: string | null; due_date: string | null;
  steps_total: number; steps_done: number; subtasks?: StepSummary[];
};

/** Where a task came from: people, an SOP run or an AgentHub run (source_module). */
export type TaskSource = "team" | "sop" | "agenthub";

export type WorkCounts = { steps_total: number; steps_done: number; checklist_total: number; checklist_done: number };
export type BotTool = { name: string; description: string };
export type BotSummary = { id: string; name: string; availability: string; last_seen: string | null;
  enabled?: boolean; tools_count?: number; used_tools_count?: number };
export type UsedToolsResponse = { tools: BotTool[] };
export type BotDetailsResponse = { bot: BotSummary & { tools: BotTool[]; capabilities: string[] };
  summary: WorkCounts & { tasks_total: number; tasks_done: number } };
export type RunReport = { id: string; task_id: number; task_title: string; task_status: string | null;
  bot_id: string; bot_name: string; state: "succeeded" | "failed"; message: string; summary: string;
  started_at: string | null; finished_at: string | null; elapsed_seconds: number | null;
  counts: WorkCounts | null; tools_used: string[]; results: { name: string; url: string; kind: string }[];
  unfinished: { kind: string; text: string }[]; unfinished_truncated: boolean };
export type RunReportsPage = { reports: RunReport[]; next_cursor: string | null };

export type BoardTask = {
  id: number;
  source?: TaskSource;
  image_label: string;
  board_list: string | null;
  /** Which of its board's own statuses it sits in (see boardStatusGroups). */
  status_id?: string | null;
  manual_status: string | null;
  status?: string | null;
  priority: string | null;
  /** Which of its board's own priorities it shows (see priorityHome); the level stays in priority. */
  priority_id?: string | null;
  /** The immediate step that moves the task forward. */
  next_action?: string | null;
  /** The pop-up's Overview: up to 8 coloured labels of the task's own. */
  traffic_lights?: TrafficLight[];
  /** The main note's name (its text is note); null = "Notes". */
  note_title?: string | null;
  /** The Overview's other notes, beside the main one. */
  notes?: TaskNote[];
  assigned_user: string | null;
  bot_id?: string | null;
  bot_name?: string | null;
  run?: { id: string; state: "running" | "blocked" | "failed" | "succeeded"; progress: number | null;
    started_at: string | null; finished_at: string | null; updated_at: string | null; message: string } | null;
  start_date: string | null;
  end_date: string | null;
  due_date: string | null;
  style: string | null;
  content_type: string | null;
  note: string | null;
  progress: number | null;
  steps: StepSummary[];
  steps_total: number;
  steps_done: number;
  stage_rejected: boolean;
  work_counts?: WorkCounts;
  tags: string[];
  /** Who made the task (user id), for My tasks › Delegated. */
  created_by?: number | null;
  /** Board order: lower comes first. A dragged card keeps the value it was given. */
  sort_key?: number;
  created_at: string | null;
  updated_at: string | null;
};

export type BoardList = { label?: string; id: string; title: string; position: number; color: string; space_id?: string | null; folder_id?: string | null;
  /** Made with Add group: a section of the view, not a board in the left panel. */
  is_group?: boolean; icon?: string | null; icon_color?: string | null };
/** A Folder groups lists inside a space (ClickUp: Space › Folder › List). */
export type BoardFolder = { id: string; space_id: string; title: string; position: number };
/** A Space groups lists in the left panel (ClickUp's Spaces). */
export type BoardSpace = { id: string; title: string; color: string; position: number };

export type Me = {
  id: number; name: string; role: string;
  can_edit: boolean; can_create: boolean; can_status: boolean;
  can_priority: boolean; can_style: boolean; can_review: boolean;
};

export type BoardResponse = { lists: BoardList[]; tasks: BoardTask[]; me: Me; users?: string[]; spaces?: BoardSpace[]; folders?: BoardFolder[];
  bots?: BotSummary[];
  /** Team names for the status columns (key = the real status); missing = the default name. */
  status_labels?: Record<string, Record<string, string>>;
  board_statuses?: Record<string, BoardStatus[]>;
  board_priorities?: Record<string, BoardPriority[]> };

export type ChecklistItem = { id: string; text: string; done: boolean };
/** A traffic light: what it says and its colour (the server keeps 8 at most). */
export type TrafficLight = { id: string; text: string; color: string };
export const MAX_TRAFFIC_LIGHTS = 8;
/** A note beside the task's main one: its own name and text. */
export type TaskNote = { id: string; title: string; body: string };
/** The main note plus up to 9 more (the server's limit). */
export const MAX_NOTES = 10;
export type StepFile = { id: string; name: string; url: string; kind: AssetKind; added_at?: string };
export type Step = {
  id: string; text: string; done: boolean; status?: StepStatus;
  priority?: string | null; assignee?: string | null;
  start_date?: string | null; due_date?: string | null; notes?: string;
  checklist?: ChecklistItem[]; tags?: string[]; files?: StepFile[];
  subtasks?: Step[]; created_at?: string;
  [key: string]: unknown;
};

export type Asset = { id: string; name: string; kind: AssetKind; isVideo: boolean; addedAt?: string | null; url: string; inline?: boolean };
export type Assets = Record<AssetKind, Asset[]>;
export type Approval = { m1: boolean; m2: boolean; status: string };

export type ActivityEntry = {
  id: string; kind: "comment" | "event" | "history"; body: string; actor: string;
  step_id: string; created_at: string | null; edited_at: string | null; can_edit: boolean;
  item_id?: number; item_title?: string;
  bot_id?: string | null; run_id?: string | null;
  report?: { state?: string; progress?: number | null; message?: string; tool_name?: string | null } | null;
};

export type TaskDetail = {
  task: BoardTask; steps: Step[]; checklist: ChecklistItem[]; files: Assets;
  approvals: Record<string, Approval>; activity: ActivityEntry[]; me: Me;
};

export type ActivityPage = { entries: ActivityEntry[]; next_before: string | null };

export type OpTarget = "steps" | "checklist" | "tags" | "files" | "approvals";
export type Op = {
  target: OpTarget; op: "add" | "update" | "delete" | "move" | "set" | "set_all";
  path?: string[]; step_path?: string[]; id?: string; key?: string; index?: number;
  kind?: AssetKind; status?: string; value?: unknown;
};

export type TaskPatch = Partial<{
  label: string; status: string; priority: string; assigned_user: string;
  start_date: string; end_date: string; due_date: string; note: string;
  style: string; content_type: string; board_list: string; bot_id: string; next_action: string;
  traffic_lights: TrafficLight[]; note_title: string; notes: TaskNote[];
}>;

/** Patch field → board row field. */
export const PATCH_FIELD: Record<keyof TaskPatch, keyof BoardTask> = {
  label: "image_label", status: "manual_status", priority: "priority", assigned_user: "assigned_user",
  start_date: "start_date", end_date: "end_date", due_date: "due_date", note: "note",
  style: "style", content_type: "content_type", board_list: "board_list", bot_id: "bot_id", next_action: "next_action",
  traffic_lights: "traffic_lights", note_title: "note_title", notes: "notes",
};

export function applyPatchToTask(task: BoardTask, patch: TaskPatch): BoardTask {
  const next = { ...task } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    const field = PATCH_FIELD[key as keyof TaskPatch];
    if (field) next[field] = value === "" && key !== "priority" ? null : value; // "" is a cleared priority
  }
  return next as BoardTask;
}

// ---------------------------------------------------------------- groups
export const OTHER_GROUP = "Other";

/** Which list a task shows under. Same rule the board used before: an empty
 *  list means DONE when the task is Done, otherwise TODO. A list name that no
 *  longer exists lands in "Other", so a task is never hidden. */
export function groupTitleFor(task: Pick<BoardTask, "board_list" | "manual_status">, lists: BoardList[]): string {
  const find = (title: string) => lists.find((l) => l.title.trim().toLowerCase() === title.trim().toLowerCase());
  const stored = (task.board_list || "").trim();
  if (stored) return find(stored)?.title ?? OTHER_GROUP;
  const fallback = (task.manual_status || "").toLowerCase() === "done" ? "DONE" : "TODO";
  return find(fallback)?.title ?? (fallback === "TODO" ? lists[0]?.title : undefined) ?? OTHER_GROUP;
}

/** A board's own column, like ClickUp's custom statuses. Its group decides the real
 *  status a task gets (base keeps what the default Blocked / In review columns meant). */
export type StatusGroup = "not_started" | "active" | "done";
export type BoardStatus = { id: string; name: string; group: StatusGroup; color: string; base?: "Stuck" | "review" | null; icon?: string | null;
  /** Group by List: the section is the status, so picking it moves the task to this list. */
  list?: string; owns?: (task: BoardTask) => boolean;
  /** Group by Status: a default column, picking it sets this real status. */
  real?: string };
/** A board's own priority: its name, colour and icon, on one of the four real levels
 *  (Task Sheet, sorting and work orders keep reading the level). */
export type PriorityBase = "Urgent" | "High" | "Medium" | "Low";
export const PRIORITY_BASES: readonly PriorityBase[] = ["Urgent", "High", "Medium", "Low"];
/** base null = a priority of its own, with no level (the task's level reads as none). */
export type BoardPriority = { id: string; name: string; base: PriorityBase | null; color: string; icon?: string | null };
/** A picked board priority travels through onPriority as "prio:<id>"; a plain level or "" as itself. */
export const BOARD_PRIORITY = "prio:";
export const boardPriorityId = (value: string) => (value.startsWith(BOARD_PRIORITY) ? value.slice(BOARD_PRIORITY.length) : null);
/** The board priority a task shows: its chosen one while it still fits the level, else the first on that level. */
export function priorityHome(task: Pick<BoardTask, "priority" | "priority_id">, priorities: BoardPriority[]): BoardPriority | null {
  const level = PRIORITY_BASES.find((b) => b.toLowerCase() === (task.priority ?? "").trim().toLowerCase());
  if (!level) return priorities.find((p) => p.id === task.priority_id && !p.base) ?? null;
  return priorities.find((p) => p.id === task.priority_id && p.base === level) ?? priorities.find((p) => p.base === level) ?? null;
}

const CUSTOM_STATUS = "custom:";
export const customStatusId = (value: string) => (value.startsWith(CUSTOM_STATUS) ? value.slice(CUSTOM_STATUS.length) : null);
/** The name decides: renaming "In review" to "AEO" must stop sending its tasks for approval. */
export const sendsForReview = (status: Pick<BoardStatus, "name" | "group">) => status.group !== "done" && /\breview/i.test(status.name);
export const baseStatusOf = (status: BoardStatus) => sendsForReview(status) ? "review" : (status.base === "Stuck" ? "Stuck" : null) ?? (status.group === "done" ? "Done" : status.group === "active" ? "Working on it" : "Open");

/** A column added on the board with just a name and a colour (owner's Loom, 23 Nov): its name says
 *  what it means. The first column is where work starts, a "Done" one closes tasks, a "Blocked" one
 *  marks them stuck, the rest are in progress. Edit statuses can still change it. */
export function newBoardStatus(name: string, color: string, current: BoardStatus[]): BoardStatus {
  const group: StatusGroup = /\b(done|completed?|closed|finished)\b/i.test(name) ? "done"
    : current.some((s) => s.group === "not_started") ? "active" : "not_started";
  return { id: newClientId("st-"), name, color, group, base: group === "active" && /\b(blocked|stuck)\b/i.test(name) ? "Stuck" : undefined };
}
/** A board's columns with one added: a closing column goes last, any other before the closing ones. */
export function withStatus(current: BoardStatus[], added: BoardStatus): BoardStatus[] {
  const done = added.group === "done" ? -1 : current.findIndex((s) => s.group === "done");
  return done < 0 ? [...current, added] : [...current.slice(0, done), added, ...current.slice(done)];
}

/** A task stays in its chosen status while that still fits its real status; if the
 *  status was deleted, or changed from another page, it goes to the first that fits. */
export function statusHome(task: BoardTask, statuses: BoardStatus[], level: string): BoardStatus {
  const group: StatusGroup = level === "Done" ? "done" : level === "Open" || level === "Not Started" ? "not_started" : "active";
  const base = level === "Stuck" ? "Stuck" : level.startsWith("Done (Pending") ? "review" : null;
  const section = statuses.find((s) => s.owns?.(task));
  if (section) return section;
  const chosen = statuses.find((s) => s.id === task.status_id && s.group === group);
  return chosen ?? (base && statuses.find((s) => base === "review" ? sendsForReview(s) : s.base === base)) ?? statuses.find((s) => s.group === group) ?? statuses[0];
}

export function boardStatusGroups(tasks: BoardTask[], statuses: BoardStatus[], levelOf: (task: BoardTask) => string): Group[] {
  // A board with no columns yet shows none; tasks that reached it anyway sit in "Other", never hidden.
  if (!statuses.length) return tasks.length ? [{ title: OTHER_GROUP, color: "#87909E", list: null, tasks }] : [];
  const columns = new Map(statuses.map((s) => [s.id, [] as BoardTask[]]));
  for (const task of tasks) {
    columns.get(statusHome(task, statuses, levelOf(task)).id)!.push(task);
  }
  return statuses.map((s) => ({ title: s.name, color: s.color, list: null, status: `${CUSTOM_STATUS}${s.id}`, tasks: columns.get(s.id)! }));
}

/** Tasks point at a list by its title, so titles stay unique. A second "Ads" in
 *  another space is stored as "Ads ~~<list id>" and people only ever see "Ads". */
const LIST_KEY_MARK = " ~~";
export const listName = (title: string) => title.split(LIST_KEY_MARK)[0];
export const listKey = (name: string, id: string, lists: BoardList[]) =>
  lists.some((l) => l.id !== id && l.title.toLowerCase() === name.toLowerCase()) ? `${name}${LIST_KEY_MARK}${id}` : name;
/** For pickers listing every list: same-named lists also say which space they are in. */
export const listLabel = (title: string, lists: BoardList[]) => lists.find((l) => l.title === title)?.label ?? listName(title);
export const sameNameInSpace = (name: string, spaceId: string | null | undefined, lists: BoardList[], exceptId?: string) =>
  lists.some((l) => l.id !== exceptId && (l.space_id ?? null) === (spaceId ?? null) && listName(l.title).toLowerCase() === name.toLowerCase());

/** A column / section: one list, or (Group by: Status) one status, whose value moving a card sets. */
/** title is the group's key (list title or the status column's own name); label is what people see when renamed. */
export type Group = { title: string; label?: string; color: string; list: BoardList | null; status?: string; tasks: BoardTask[] };
export const groupName = (group: Pick<Group, "title" | "label">) => group.label || group.title;

/** The Option E template's department colours; lists take them in order. */
export const GROUP_COLORS = ["#7B68EE", "#FDAB3D", "#A25DDC", "#00C875", "#FF7575", "#E8697D", "#0AA5A0", "#64748B"];
export const listColor = (lists: BoardList[], title: string) => {
  const index = lists.findIndex((l) => l.title === title);
  return index < 0 ? "#87909E" : lists[index].icon_color ?? GROUP_COLORS[index % GROUP_COLORS.length];
};

export function groupTasks(tasks: BoardTask[], lists: BoardList[]): Group[] {
  const groups = new Map<string, Group>();
  lists.forEach((list, index) => groups.set(list.title, { title: list.title, label: listName(list.title), color: GROUP_COLORS[index % GROUP_COLORS.length], list, tasks: [] }));
  for (const task of tasks) {
    const title = groupTitleFor(task, lists);
    if (!groups.has(title)) groups.set(title, { title, color: "#87909E", list: null, tasks: [] });
    groups.get(title)!.tasks.push(task);
  }
  return [...groups.values()].filter((group) => group.list || group.tasks.length);
}

/** Every word of the query must appear somewhere in the task. */
export function matchesQuery(task: BoardTask, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = [
    task.image_label, task.style, task.assigned_user, task.content_type, task.note,
    `#${task.id}`, ...task.tags, ...task.steps.map((s) => s.text),
  ].filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** "Varinder/Anand" is two people for the Team view; the stored text stays as is. */
export function peopleOf(assigned: string | null | undefined): string[] {
  return (assigned || "").split(/[/,&]/).map((name) => name.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- steps
export function stepStatus(step: Pick<Step, "status" | "done">): StepStatus {
  return step.status && STEP_STATUSES.includes(step.status) ? step.status : step.done ? "Done" : "Open";
}

export function countSteps(steps: Step[] | undefined): { total: number; done: number } {
  let total = 0;
  let done = 0;
  for (const step of steps || []) {
    total += 1;
    if (stepStatus(step) === "Done") done += 1;
    const inner = countSteps(step.subtasks);
    total += inner.total;
    done += inner.done;
  }
  return { total, done };
}

export function findStep(steps: Step[], path: string[]): Step | null {
  let level = steps;
  let found: Step | null = null;
  for (const id of path) {
    found = level.find((step) => String(step.id) === id) ?? null;
    if (!found) return null;
    level = found.subtasks || [];
  }
  return found;
}

export function newClientId(prefix: string): string {
  const raw = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  return `${prefix}${raw.replace(/-/g, "").slice(0, 10)}`;
}

function located(steps: Step[], path: string[]): { siblings: Step[]; index: number; step: Step } | null {
  let siblings = steps;
  for (let depth = 0; depth < path.length; depth += 1) {
    const index = siblings.findIndex((step) => String(step.id) === path[depth]);
    if (index < 0) return null;
    if (depth === path.length - 1) return { siblings, index, step: siblings[index] };
    siblings[index].subtasks = siblings[index].subtasks || [];
    siblings = siblings[index].subtasks!;
  }
  return null;
}

function moveItem<T>(items: T[], from: number, to: number) {
  const [item] = items.splice(from, 1);
  items.splice(Math.min(Math.max(to, 0), items.length), 0, item);
}

function linkKind(url: string): AssetKind {
  if (/\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i.test(url)) return "videos";
  if (/\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(url)) return "images";
  return "source";
}

export function linkName(url: string): string {
  if (url.includes("docs.google.com/spreadsheets")) return "Google Sheet";
  if (url.includes("docs.google.com/document")) return "Google Doc";
  if (url.includes("drive.google.com")) return "Drive file";
  const tail = url.split("?")[0].replace(/\/+$/, "").split("/").pop();
  return (tail || url).slice(0, 200);
}

export function workAssets(files: Assets): Asset[] {
  return [...files.images, ...files.videos];
}

/** Task Tracker's video test (isVideoUrl + Drive file links); the server sends isVideo with the same rule. */
const isTrackerVideo = (url: string) =>
  /^(data:video|blob:)|\.(mp4|webm|ogg|mov|m4v|mkv|flv|avi)(\?|#|$)|youtube\.com|youtu\.be|vimeo\.com|loom\.com|streamable\.com|wistia\.com/i.test(url.trim())
  || /drive\.google\.com\/file\/d\/[^/]+|[?&]id=[^&]+/.test(url);

/** Keys are positions in the images-then-videos list; keep each approval on its own file when files are added or removed. */
function rekeyApprovals(approvals: Record<string, Approval>, before: Asset[], after: Asset[]) {
  const moved: Record<string, Approval> = {};
  before.forEach((asset, position) => {
    const record = approvals[approvalKey(asset, position)];
    const next = after.findIndex((a) => a.id === asset.id);
    if (record && next >= 0) moved[approvalKey(asset, next)] = record;
  });
  before.forEach((asset, position) => { delete approvals[approvalKey(asset, position)]; });
  Object.assign(approvals, moved);
}

export function approvalKey(asset: Asset, position: number): string {
  return `${asset.isVideo || asset.kind === "videos" ? "videos" : "images"}_${position}`;
}

type OpState = { steps: Step[]; checklist: ChecklistItem[]; tags: string[]; files: Assets; approvals: Record<string, Approval> };

function applyListOp(items: ChecklistItem[], op: Op) {
  const value = (op.value || {}) as Partial<ChecklistItem>;
  if (op.op === "add") {
    const item = { id: String(value.id || newClientId("c")), text: String(value.text || "").trim(), done: false };
    if (typeof op.index === "number") items.splice(op.index, 0, item);
    else items.push(item);
    return;
  }
  const index = items.findIndex((item) => item.id === op.id);
  if (index < 0) return;
  if (op.op === "update") items[index] = { ...items[index], ...value };
  else if (op.op === "delete") items.splice(index, 1);
  else if (op.op === "move" && typeof op.index === "number") moveItem(items, index, op.index);
}

function applyTagOp(tags: string[], op: Op) {
  const tag = String(op.value || "").trim().replace(/\s+/g, " ");
  const present = tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
  if (op.op === "add" && present < 0 && tag) tags.push(tag);
  if (op.op === "delete" && present >= 0) tags.splice(present, 1);
}

/** Apply ops to a copy of the pop-up's data for an instant screen update. */
export function applyOpsLocally<T extends Partial<OpState>>(source: T, ops: Op[]): T {
  const state = structuredClone(source) as T & OpState;
  for (const op of ops) {
    if (op.target === "steps") {
      const path = op.path || [];
      const value = (op.value || {}) as Partial<Step>;
      if (op.op === "add") {
        const parent = path.length ? located(state.steps, path)?.step : null;
        if (path.length && !parent) continue;
        const siblings = parent ? (parent.subtasks = parent.subtasks || []) : state.steps;
        const step: Step = { id: String(value.id || newClientId("s")), text: String(value.text || "").trim(), done: false, status: "Open" };
        if (typeof op.index === "number") siblings.splice(op.index, 0, step);
        else siblings.push(step);
        continue;
      }
      const at = located(state.steps, path);
      if (!at) continue;
      if (op.op === "update") {
        const next: Step = { ...at.step, ...value };
        if ("status" in value || "done" in value) {
          const status = "status" in value ? (value.status as StepStatus) : value.done ? "Done" : stepStatus(at.step) === "Done" ? "Open" : stepStatus(at.step);
          next.status = status;
          next.done = status === "Done";
        }
        at.siblings[at.index] = next;
      } else if (op.op === "delete") at.siblings.splice(at.index, 1);
      else if (op.op === "move" && typeof op.index === "number") moveItem(at.siblings, at.index, op.index);
      continue;
    }
    if (op.step_path?.length) {
      const step = located(state.steps, op.step_path)?.step;
      if (!step) continue;
      if (op.target === "checklist") applyListOp((step.checklist = [...(step.checklist || [])]), op);
      if (op.target === "tags") applyTagOp((step.tags = [...(step.tags || [])]), op);
      if (op.target === "files") {
        const files = (step.files = [...(step.files || [])]);
        const value = (op.value || {}) as Partial<StepFile>;
        if (op.op === "add") {
          const url = String(value.url || "");
          files.push({ id: String(value.id || newClientId("f")), name: String(value.name || linkName(url)), url, kind: linkKind(url) });
        } else if (op.op === "delete") step.files = files.filter((f) => f.id !== op.id);
      }
      continue;
    }
    if (op.target === "checklist") applyListOp(state.checklist, op);
    else if (op.target === "tags") applyTagOp(state.tags, op);
    else if (op.target === "files") {
      const value = (op.value || {}) as Partial<Asset>;
      const before = workAssets(state.files);
      if (op.op === "add") {
        const url = String(value.url || "");
        const kind = op.kind || linkKind(url);
        state.files[kind] = [...state.files[kind], {
          id: String(value.id || newClientId("f")), name: String(value.name || linkName(url)), url, kind,
          isVideo: kind === "videos" || isTrackerVideo(url), addedAt: new Date().toISOString(),
        }];
      } else if (op.op === "delete") {
        for (const kind of ["source", "images", "videos"] as AssetKind[]) {
          state.files[kind] = state.files[kind].filter((asset) => asset.id !== op.id);
        }
      }
      rekeyApprovals(state.approvals, before, workAssets(state.files));
    } else if (op.target === "approvals") {
      const work = workAssets(state.files);
      if (op.op === "set_all") {
        work.forEach((asset, position) => {
          state.approvals[approvalKey(asset, position)] = { m1: op.status === "Approved", m2: op.status === "Approved", status: String(op.status) };
        });
      } else if (op.op === "set" && op.key) {
        const record = state.approvals[op.key] || { m1: false, m2: false, status: "Pending" };
        state.approvals[op.key] = { ...record, ...(op.value as Partial<Approval>) };
      }
    }
  }
  return state;
}

// ---------------------------------------------------------------- display helpers
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-02" → "Nov 2". Dates are calendar days, so no timezone shift. */
export function shortDate(date: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || "");
  return match ? `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}` : "";
}

export function isOverdue(date: string | null | undefined, done: boolean, today = new Date()): boolean {
  if (!date || done) return false;
  const local = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return date.slice(0, 10) < local;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.round((now - then) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  const date = new Date(then);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

export function initials(name: string | null | undefined): string {
  const parts = (name || "").split(/[\s@._-]+/).filter(Boolean);
  return (parts.slice(0, 2).map((part) => part[0]).join("") || "?").toUpperCase();
}

// The Option E template's people palette.
const AVATAR_COLORS = ["#579BFC", "#00C875", "#A25DDC", "#FDAB3D", "#FF7575", "#E8697D", "#0AA5A0", "#64748B", "#7B68EE", "#22A06B"];

/** Same person, same colour, everywhere. */
export function avatarColor(name: string | null | undefined): string {
  let hash = 0;
  for (const char of (name || "").toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

export function percent(done: number, total: number): number {
  return total ? Math.round((done / total) * 100) : 0;
}

/** A style is normally a style number; tasks made from a Custom Page store an
 *  internal link ("Custom Page: custom-page-…:source-…"). Show people a name, not that ID. */
export function styleLabel(style: string | null | undefined): string {
  const value = (style ?? "").trim();
  if (/^custom page\s*:/i.test(value)) return "Custom Page";
  // Tasks made on a rebuilt page ("Audit: email-marketing:…") show the page's name.
  const page = /^audit\s*:\s*([^:]+):/i.exec(value)?.[1];
  if (page) {
    const name = page.replace(/-/g, " ");
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return value;
}
export const isLinkedStyle = (style: string | null | undefined) => /^(custom page|audit)\s*:/i.test((style ?? "").trim());

/** Assignee choices: exactly the active users in Settings › User management. Names already on
 *  tasks stay on those tasks untouched; they're only offered here if Settings has no users yet. */
export function assigneeChoices(board: BoardResponse | undefined): string[] {
  const seen = new Map<string, string>();
  const source = board?.users?.length ? board.users : (board?.tasks ?? []).flatMap((t) => peopleOf(t.assigned_user));
  for (const name of source) {
    const key = name.trim().toLowerCase();
    if (key && !seen.has(key)) seen.set(key, name.trim());
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function matchesTaskOwner(task: BoardTask, owner: string | null): boolean {
  if (!owner) return true;
  if (owner.startsWith("bot:")) return task.bot_id === owner.slice(4);
  return peopleOf(task.assigned_user).some(name => name.toLowerCase() === owner.toLowerCase());
}

/** A card's place on the board (cards nobody moved stay newest first). */
export const sortKey = (task: Pick<BoardTask, "id" | "sort_key">) => task.sort_key ?? -task.id;

