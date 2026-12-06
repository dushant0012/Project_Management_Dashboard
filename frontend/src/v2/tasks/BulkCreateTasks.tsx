/**
 * One click: approve the proposal for every problem on the page that has no
 * task yet. With a page bot, the bot gets them all; otherwise each goes to
 * the row's owner (or stays unassigned). Steps become each task's checklist.
 */
import { CheckCheck, Loader2 } from "lucide-react";
import { useState } from "react";
import type { BoardResponse, BoardTask } from "../../components/task_management/model";
import type { Finding } from "../templates/audit/types";
import type { TreeRow } from "../types";
import type { TaskDraft } from "./CreateTaskForm";
import { pageBot, useCreateFixTask } from "./fixTask";
import { taskStyleFor } from "./recordTasks";

export interface BulkItem {
  row: TreeRow;
  finding: Finding;
  draft: TaskDraft;
}

interface Props {
  page: string;
  board: BoardResponse;
  connectionKey: string;
  items: BulkItem[];
  existing: BoardTask[];
  /** The page's bot; approving gives it every task. */
  botId?: string;
  onDone: (created: number) => void;
}

export function BulkCreateTasks({ page, board, connectionKey, items, existing, botId, onDone }: Props) {
  const create = useCreateFixTask();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const bot = pageBot(board, botId);

  const titles = new Set(existing.map((t) => t.image_label));
  const todo = items.filter((i) => !titles.has(i.draft.title));
  if (todo.length === 0) return null;

  const run = async () => {
    const who = bot ? bot.name : "each row's owner";
    if (!window.confirm(`Approve ${todo.length} proposal${todo.length === 1 ? "" : "s"}? ${bot ? `${who} gets the tasks and does the steps.` : "Each task goes to the row's owner when it has one."}`)) return;
    setBusy(true);
    let created = 0;
    for (const { row, draft } of todo) {
      try {
        await create({ board, connectionKey, style: taskStyleFor(page, row.id), draft, owner: bot ? `bot:${bot.id}` : row.meta?.owner || "", approved: true });
        created += 1;
      } catch {
        /* keep going; the count shows what got made */
      }
      setProgress(created);
    }
    setBusy(false);
    onDone(created);
  };

  return (
    <button type="button" disabled={busy} onClick={() => void run()} className="btn-primary inline-flex h-9 items-center gap-1.5 whitespace-nowrap" title={`Turn every problem that has no task yet into a task${bot ? ` for ${bot.name}` : ""}, using the fix it proposed`}>
      {busy ? <Loader2 size={14} className="animate-spin" /> : <CheckCheck size={14} />}
      {busy ? `Approving… ${progress}/${todo.length}` : `Approve ${todo.length} fix${todo.length === 1 ? "" : "es"}`}
    </button>
  );
}
