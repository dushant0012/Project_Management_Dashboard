/**
 * One way to save a fix task, used by every place that makes one: the
 * proposal card (Approve), the "Edit first" form and the bulk button.
 * A task is a Task Management task linked to its row, with the steps as its
 * checklist. When a bot does it, the note says who approved it.
 */
import { newClientId, type BoardResponse } from "../../components/task_management/model";
import { useApplyOpsMutation, useCreateTaskMutation, usePatchTaskMutation } from "../../store/taskManagementApi";
import type { TaskDraft } from "./CreateTaskForm";

export function inDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export const dueFor = (priority: string) => inDays(priority === "Urgent" || priority === "High" ? 2 : 5);

export function todoList(board: BoardResponse): string {
  return board.lists.find((l) => /^to\s?do$/i.test(l.title))?.title ?? board.lists[0]?.title ?? "TODO";
}

/** The page's bot if it's registered and on, else none. */
export function pageBot(board: BoardResponse | null | undefined, botId?: string) {
  if (!board || !botId) return null;
  return (board.bots ?? []).find((b) => b.id === botId && b.enabled !== false) ?? null;
}

export interface FixTaskInput {
  board: BoardResponse;
  connectionKey: string;
  style: string;
  draft: TaskDraft;
  /** "bot:<id>" or a person's name; empty leaves it unassigned. */
  owner: string;
  due?: string;
  /** Set when someone approved the bot's plan. */
  approved?: boolean;
  /** Set when an autopilot rule approved it (nobody clicked). */
  autopilot?: boolean;
}

export function useCreateFixTask() {
  const [createTask] = useCreateTaskMutation();
  const [patchTask] = usePatchTaskMutation();
  const [applyOps] = useApplyOpsMutation();
  return async ({ board, connectionKey, style, draft, owner, due, approved, autopilot }: FixTaskInput): Promise<number> => {
    const isBot = owner.startsWith("bot:");
    const steps = draft.steps.map((s) => s.trim()).filter(Boolean);
    const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const approval = autopilot ? `\n\nStarted on autopilot on ${today} (this kind of fix is set to run without asking; change it on the Company page). The bot does the steps below and reports back in Activity.` : approved ? `\n\nApproved by ${board.me?.name || "someone"} on ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.${isBot ? " The bot does the steps below and reports back in Activity." : ""}` : "";
    const human = draft.human ? `\n\nNeeds from a person: ${draft.human}` : "";
    const note = [draft.problem.trim(), approval, human, steps.length ? `\n\nHow it will be done:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : ""].join("").trim();
    const { id } = await createTask({
      connectionKey,
      label: draft.title.trim(),
      style,
      board_list: todoList(board),
      priority: draft.priority,
      assigned_user: owner && !isBot ? owner : undefined,
      due_date: due ?? dueFor(draft.priority),
      note,
    }).unwrap();
    if (isBot) await patchTask({ connectionKey, id, patch: { bot_id: owner.slice(4) } }).unwrap();
    if (steps.length) {
      await applyOps({ connectionKey, id, ops: steps.map((text) => ({ target: "checklist", op: "add", value: { id: newClientId("ck-"), text } })) }).unwrap();
    }
    return id;
  };
}
