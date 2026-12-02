/*
 * The Task Template's board. It holds the same shapes the real API returns and is
 * loaded from and saved to /api/task-template/state. It never reaches Task Management.
 */
import {
  countSteps, percent, stepStatus,
  type ActivityEntry, type BoardFolder, type BoardList, type BoardPriority, type BoardResponse, type BoardSpace, type BoardStatus, type BoardTask, type Me, type Step, type StepSummary, type TaskDetail,
} from "../../task_management/model";
import type { WorkReport } from "../../../store/taskManagementApi";
import type { SheetTagCategory } from "../../SheetTagsPanel";

export const DEMO_CONNECTION = "task-template";

export type DemoState = {
  spaces: BoardSpace[]; folders: BoardFolder[]; lists: BoardList[];
  tasks: Map<number, TaskDetail>;
  statusLabels: Record<string, Record<string, string>>;
  boardStatuses: Record<string, BoardStatus[]>;
  boardPriorities: Record<string, BoardPriority[]>;
  /** Newest first, across every task. */
  activity: ActivityEntry[];
  workReports: Map<number, WorkReport[]>;
  /** The pop-up Tags tab's categories (Task Management keeps them in a sheet). */
  tagCatalog?: SheetTagCategory[];
  nextId: number;
  me: Me;
  people: string[];
};

export const now = () => new Date().toISOString();

export function summarize(step: Step): StepSummary {
  const inner = countSteps(step.subtasks);
  const status = stepStatus(step);
  return {
    id: String(step.id), text: step.text, done: status === "Done", status, assignee: step.assignee ?? null, priority: step.priority ?? null, due_date: step.due_date ?? null,
    steps_total: inner.total, steps_done: inner.done, subtasks: (step.subtasks ?? []).map(summarize),
  };
}

/** The board row is derived from the task's full record, so the two can never disagree. */
export function refresh(detail: TaskDetail): BoardTask {
  const counts = countSteps(detail.steps);
  detail.task = {
    ...detail.task, steps: detail.steps.map(summarize), steps_total: counts.total, steps_done: counts.done,
    progress: (detail.task.manual_status || "").toLowerCase() === "done" ? 100 : percent(counts.done, counts.total),
    work_counts: { steps_total: counts.total, steps_done: counts.done, checklist_total: detail.checklist.length, checklist_done: detail.checklist.filter((item) => item.done).length },
  };
  return detail.task;
}

export function newTask(state: DemoState, fields: Partial<BoardTask> & Pick<BoardTask, "image_label" | "board_list">): TaskDetail {
  const id = state.nextId++;
  const stamp = now();
  const detail: TaskDetail = {
    task: {
      source: "team", status: "in_progress", manual_status: "Not Started", priority: "", assigned_user: null, start_date: null, end_date: null, due_date: null,
      style: null, content_type: null, note: null, progress: 0, steps: [], steps_total: 0, steps_done: 0, stage_rejected: false, tags: [], created_by: state.me.id,
      created_at: stamp, updated_at: stamp, ...fields, id, // a duplicate passes its source's fields: the id stays new
    },
    steps: [], checklist: [], files: { source: [], images: [], videos: [] }, approvals: {}, activity: [], me: state.me,
  };
  state.tasks.set(id, detail);
  return detail;
}

/** One line in a task's activity and in the board's Activity tab. */
export function record(state: DemoState, detail: TaskDetail, body: string, more: Partial<ActivityEntry> = {}): ActivityEntry {
  const entry: ActivityEntry = {
    id: `${more.kind === "comment" ? "a" : "e"}${state.nextId++}`, kind: "event", body, actor: state.me.name, step_id: "", created_at: now(), edited_at: null, can_edit: false,
    item_id: detail.task.id, item_title: detail.task.image_label, ...more,
  };
  detail.activity.unshift(entry);
  state.activity.unshift(entry);
  detail.task.updated_at = entry.created_at;
  return entry;
}

/** Saved shape: Maps become arrays. */
export type SavedState = Omit<DemoState, "tasks" | "workReports" | "me" | "people"> & { tasks: TaskDetail[]; workReports: [number, WorkReport[]][] };

// ponytail: the whole board is saved on every change, so old change lines are trimmed (comments always stay).
// Move to per-item rows if the template ever grows past a few MB.
const trimEvents = (entries: ActivityEntry[], keep: number) => { let events = 0; return entries.filter((entry) => entry.kind === "comment" || ++events <= keep); };

export const toSaved = ({ tasks, workReports, me: _me, people: _people, ...rest }: DemoState): SavedState => ({
  ...rest, activity: trimEvents(rest.activity, 300),
  tasks: [...tasks.values()].map((detail) => ({ ...detail, activity: trimEvents(detail.activity, 50) })),
  workReports: [...workReports.entries()],
});

/** An empty template (only TODO, where a deleted board's tasks land) or the saved one. */
export function createDemoState(me: Me, people: string[], saved?: SavedState | null): DemoState {
  const empty = {
    spaces: [], folders: [], lists: [{ id: "list-todo", title: "TODO", color: "#87909E", space_id: null, folder_id: null, position: 0 }],
    statusLabels: {}, boardStatuses: {}, boardPriorities: {}, activity: [], nextId: 1001,
  };
  const base = { ...empty, ...saved };
  const tasks = new Map((saved?.tasks ?? []).map((detail) => [detail.task.id, { ...detail, me }]));
  tasks.forEach(refresh); // counts and progress follow the saved subtasks (the demo board is saved without them)
  return { ...base, me, people, tasks, workReports: new Map(saved?.workReports ?? []) };
}

export function boardResponse(state: DemoState): BoardResponse {
  const tasks = [...state.tasks.values()].map((detail) => detail.task)
    .sort((a, b) => (a.sort_key ?? -a.id) - (b.sort_key ?? -b.id) || b.id - a.id);
  return {
    lists: state.lists, tasks, me: state.me, users: state.people, spaces: state.spaces, folders: state.folders, bots: [],
    status_labels: state.statusLabels, board_statuses: state.boardStatuses, board_priorities: state.boardPriorities,
  };
}
