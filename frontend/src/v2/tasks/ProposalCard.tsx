/**
 * The bot's proposal for one finding: here's the task, here's how I'll do it,
 * here's what I need from a person. One click approves it and the bot gets
 * the task; "Edit first" opens the full form.
 */
import { Bot, Check, Loader2, Pencil, UserRound } from "lucide-react";
import { useState } from "react";
import type { BoardResponse } from "../../components/task_management/model";
import { errorMessage } from "../../store/taskManagementApi";
import type { TaskDraft } from "./CreateTaskForm";
import { pageBot, useCreateFixTask } from "./fixTask";

interface Props {
  board: BoardResponse;
  connectionKey: string;
  style: string;
  draft: TaskDraft;
  /** The page's bot id (e.g. "seo-bot"); without one, approving gives it to the row's owner. */
  botId?: string;
  owner?: string;
  onEdit: () => void;
  onCreated: (id: number) => void;
}

export function ProposalCard({ board, connectionKey, style, draft, botId, owner, onEdit, onCreated }: Props) {
  const bot = pageBot(board, botId);
  const create = useCreateFixTask();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const doer = bot ? `bot:${bot.id}` : owner ?? "";

  const approve = async () => {
    setBusy(true);
    setError("");
    try {
      onCreated(await create({ board, connectionKey, style, draft, owner: doer, approved: true }));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-indigo-500/25 bg-dark-bg2">
      <div className="flex items-center gap-2 border-b border-indigo-500/15 bg-indigo-500/5 px-3 py-2 text-[15px] font-semibold text-indigo-700 dark:text-indigo-300">
        <Bot size={14} />
        {bot ? `${bot.name} proposes` : "Proposed task"}
        <span className="ml-auto rounded-full bg-dark-bg px-2 py-0.5 text-[13px] font-semibold text-dark-text2">{draft.priority}</span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="text-[15px] font-semibold text-dark-text">{draft.title}</div>
        {draft.steps.length > 0 && (
          <div>
            <div className="text-[13px] font-bold uppercase tracking-wide text-dark-text3">{bot ? "How I'll do it" : "How to do it"}</div>
            <ol className="mt-1 space-y-1">
              {draft.steps.map((s, i) => (
                <li key={i} className="flex gap-2 text-[15px] text-dark-text2">
                  <span className="mt-px grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-indigo-500/10 text-[13px] font-bold text-indigo-700 dark:text-indigo-300">{i + 1}</span>
                  {s}
                </li>
              ))}
            </ol>
          </div>
        )}
        {draft.human && (
          <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[15px] text-amber-800 dark:text-amber-200">
            <UserRound size={13} className="mt-0.5 shrink-0" />
            <span>
              <b>Needs from a person:</b> {draft.human}
            </span>
          </p>
        )}
        {error && <p className="text-[15px] text-red-600 dark:text-red-300">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" disabled={busy} onClick={() => void approve()} className="btn-primary inline-flex h-8 items-center gap-1.5">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            {bot ? `Approve · ${bot.name} does it` : owner ? `Approve · give to ${owner}` : "Approve · create task"}
          </button>
          <button type="button" onClick={onEdit} className="btn-secondary inline-flex h-8 items-center gap-1.5">
            <Pencil size={13} /> Edit first
          </button>
        </div>
      </div>
    </div>
  );
}
