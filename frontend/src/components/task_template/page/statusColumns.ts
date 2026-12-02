/* The default status columns, and what moving a task between columns and sections means. */
import { COMPLETION_PENDING_STATUS, COMPLETION_REJECTED_STATUS, statusPendingApproval } from "../../designer/pipelineShared";
import { taskStatusLevel } from "../../task_management/ui";
import { baseStatusOf, type BoardList, type BoardStatus, type BoardTask, type Group } from "../../task_management/model";

// Template E board columns, each mapped to the real status values. Dropping a
// card on a column sets its status; IN REVIEW sends it for approval, exactly as
// the row menu's "Mark done (needs approval)" does.
export const REVIEW = "review";
export const STATUS_COLUMNS: { title: string; color: string; status?: string; levels: string[] }[] = [
  { title: "TO DO", color: "#87909E", status: "Open", levels: ["Open", "Not Started"] },
  { title: "IN PROGRESS", color: "#4466FF", status: "Working on it", levels: ["Working on it", COMPLETION_REJECTED_STATUS] },
  { title: "IN REVIEW", color: "#F7A41D", status: REVIEW, levels: [COMPLETION_PENDING_STATUS] },
  { title: "BLOCKED", color: "#E5484D", status: "Stuck", levels: ["Stuck"] },
  { title: "DONE", color: "#00B884", status: "Done", levels: ["Done"] },
];

export const byOrder = (order: string[]) => (title: string) => { const i = order.indexOf(title); return i < 0 ? 99 : i; };
export function statusGroups(tasks: BoardTask[], order: string[], labels: Record<string, string>): Group[] {
  const rank = byOrder(order);
  return [...STATUS_COLUMNS].sort((a, b) => rank(a.title) - rank(b.title)).map((column) => ({
    title: column.title, label: labels[column.status ?? ""], color: column.color, list: null, status: column.status,
    tasks: tasks.filter((task) => column.levels.includes(taskStatusLevel(task))),
  }));
}

// The DONE section means done: entering it closes the task, leaving it reopens the task.
export const MERGED_STATUS = "merged:";
// Sections of their own in Group by Status are the ones made with Add group.
export const isSectionList = (title: string, lists: BoardList[]) => Boolean(lists.find((l) => l.title === title)?.is_group);

export function sectionStatusChange(task: BoardTask, listTitle: string, canStatus?: boolean): { status?: string } {
  if (!canStatus) return {};
  const toDone = listTitle.trim().toLowerCase() === "done";
  const isDone = taskStatusLevel(task) === "Done";
  return toDone && !isDone ? { status: "Done" } : !toDone && isDone ? { status: "Working on it" } : {};
}

/** The real status a board status stands for; a review column sends the task for approval. */
export const realStatus = (status: BoardStatus, progress: number) => { const base = baseStatusOf(status); return base === REVIEW ? statusPendingApproval(progress) : base; };
