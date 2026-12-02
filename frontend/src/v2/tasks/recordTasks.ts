/**
 * Fix tasks for v2 pages, kept in Task Management (the same board employees
 * and bots already use). A task belongs to a row through its `style`:
 * "Audit: <page>:<row id>". Several tasks can belong to one row.
 */
import { useMemo } from "react";
import type { BoardResponse, BoardTask } from "../../components/task_management/model";
import { peopleOf } from "../../components/task_management/model";
import { taskStatusLevel } from "../../components/task_management/ui";
import { useGetBoardConnectionQuery, useGetBoardQuery } from "../../store/taskManagementApi";

export const taskStyleFor = (page: string, rowId: string) => `Audit: ${page}:${rowId}`;

const stylePrefix = (page: string) => `audit: ${page}:`.toLowerCase();

/** Where a fix stands, worst-case first when a row has several tasks. */
export type FixStage = "open" | "doing" | "stuck" | "sent_back" | "review" | "fixed";

export const FIX_LABEL: Record<FixStage, string> = {
  open: "To do",
  doing: "In progress",
  stuck: "Stuck",
  sent_back: "Sent back",
  review: "Waiting approval",
  fixed: "Fixed",
};

/** Order for "most urgent first": a stuck task matters more than a finished one. */
const STAGE_RANK: Record<FixStage, number> = { stuck: 6, sent_back: 5, open: 4, doing: 3, review: 2, fixed: 1 };

export function fixStage(task: BoardTask): FixStage {
  const level = taskStatusLevel(task);
  if (level === "Done") return "fixed";
  if (level === "Done (Pending Approval)") return "review";
  if (level === "Redo") return "sent_back";
  if (level === "Stuck") return "stuck";
  if (level === "Working on it") return "doing";
  return "open";
}

/** Who has to act next on this task. */
export function whoseTurn(task: BoardTask): string {
  const stage = fixStage(task);
  if (stage === "fixed") return "";
  if (stage === "review" || stage === "stuck") return "Manager";
  if (task.bot_id) return task.bot_name || "Bot";
  return peopleOf(task.assigned_user).join(", ") || "Unassigned";
}

export interface RowFix {
  tasks: BoardTask[];
  /** The task to show for the row: the most urgent one that isn't fixed, else the latest. */
  lead: BoardTask;
  stage: FixStage;
  openCount: number;
}

export function summarise(tasks: BoardTask[]): RowFix | null {
  if (!tasks.length) return null;
  const sorted = [...tasks].sort((a, b) => STAGE_RANK[fixStage(b)] - STAGE_RANK[fixStage(a)] || b.id - a.id);
  const lead = sorted[0];
  return { tasks: sorted, lead, stage: fixStage(lead), openCount: tasks.filter((t) => fixStage(t) !== "fixed").length };
}

/** All fix tasks of one page, grouped by row id. */
export function usePageTasks(page: string) {
  const { data: connection, isError: connectionError } = useGetBoardConnectionQuery(undefined);
  const connectionKey = connection?.connection_key ?? "";
  const { currentData: board, isError: boardError } = useGetBoardQuery(connectionKey, {
    skip: !connectionKey,
    pollingInterval: 30_000,
    skipPollingIfUnfocused: true,
  });

  const { tasks, byRow } = useMemo(() => {
    const prefix = stylePrefix(page);
    const tasks = (board?.tasks ?? []).filter((t) => t.id > 0 && (t.style ?? "").toLowerCase().startsWith(prefix));
    const byRow = new Map<string, BoardTask[]>();
    for (const t of tasks) {
      // The row id keeps its case from the style; matching is case-insensitive.
      const rowId = (t.style ?? "").slice(prefix.length).trim();
      const key = rowId.toLowerCase();
      byRow.set(key, [...(byRow.get(key) ?? []), t]);
    }
    return { tasks, byRow };
  }, [board, page]);

  const fixFor = (rowId: string) => summarise(byRow.get(rowId.toLowerCase()) ?? []);

  return {
    board: board as BoardResponse | undefined,
    connectionKey,
    tasks,
    fixFor,
    unavailable: connectionError || boardError,
    canCreate: Boolean(board?.me.can_create),
  };
}
