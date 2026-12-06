/**
 * "Create task" for one audit finding: what's wrong, what to do, who does it.
 * Saves a Task Management task linked to the row, with the fix steps as its
 * checklist, and hands it to a bot when one is chosen.
 */
import { Bot, Loader2 } from "lucide-react";
import { useState } from "react";
import { assigneeChoices, type BoardResponse } from "../../components/task_management/model";
import { errorMessage } from "../../store/taskManagementApi";
import { useCreateFixTask } from "./fixTask";

const PRIORITIES = ["Urgent", "High", "Medium", "Low"] as const;

function inDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface TaskDraft {
  title: string;
  /** What's wrong, with the numbers. */
  problem: string;
  /** How to fix it, one step per line. */
  steps: string[];
  priority: (typeof PRIORITIES)[number];
  /** What only a person can do (an approval, a login, a decision). */
  human?: string;
}

interface Props {
  board: BoardResponse;
  connectionKey: string;
  style: string;
  draft: TaskDraft;
  /** The row's owner, preselected as who does it. */
  defaultOwner?: string;
  onCreated: (taskId: number) => void;
  onCancel: () => void;
}

export function CreateTaskForm({ board, connectionKey, style, draft, defaultOwner, onCreated, onCancel }: Props) {
  const [title, setTitle] = useState(draft.title);
  const [problem, setProblem] = useState(draft.problem);
  const [steps, setSteps] = useState(draft.steps.join("\n"));
  const [owner, setOwner] = useState(defaultOwner ?? "");
  const [due, setDue] = useState(inDays(draft.priority === "Urgent" || draft.priority === "High" ? 2 : 5));
  const [priority, setPriority] = useState<string>(draft.priority);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const create = useCreateFixTask();

  const people = assigneeChoices(board);
  const bots = (board.bots ?? []).filter((b) => b.enabled !== false);

  const save = async () => {
    if (!title.trim()) return setError("Give the task a title.");
    if (!owner) return setError("Choose who does it.");
    setSaving(true);
    setError("");
    try {
      const id = await create({
        board,
        connectionKey,
        style,
        owner,
        due: due || undefined,
        approved: true,
        draft: { ...draft, title, problem, steps: steps.split("\n"), priority: priority as TaskDraft["priority"] },
      });
      onCreated(id);
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const label = "mb-1 block text-[13px] font-bold uppercase tracking-wide text-slate-500 dark:text-dark-text3";
  return (
    <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 dark:border-indigo-500/30 dark:bg-indigo-500/5">
      <label className="block">
        <span className={label}>Task</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className="input-field h-9 w-full text-[15px]" />
      </label>
      <label className="block">
        <span className={label}>What's wrong</span>
        <textarea value={problem} onChange={(e) => setProblem(e.target.value)} rows={2} className="input-field w-full text-[15px]" />
      </label>
      <label className="block">
        <span className={label}>How to fix it · one step per line, becomes the checklist</span>
        <textarea value={steps} onChange={(e) => setSteps(e.target.value)} rows={4} className="input-field w-full text-[15px]" />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="block">
          <span className={label}>Who does it</span>
          <select value={owner} onChange={(e) => setOwner(e.target.value)} className="input-field h-9 w-full text-[15px]">
            <option value="">Choose…</option>
            {bots.length > 0 && (
              <optgroup label="Bots">
                {bots.map((b) => (
                  <option key={b.id} value={`bot:${b.id}`}>
                    🤖 {b.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="People">
              {people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label className="block">
          <span className={label}>Due</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="input-field h-9 w-full text-[15px]" />
        </label>
        <label className="block">
          <span className={label}>Priority</span>
          <select value={priority} onChange={(e) => setPriority(e.target.value)} className="input-field h-9 w-full text-[15px]">
            {PRIORITIES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      </div>
      {owner.startsWith("bot:") && (
        <p className="flex items-center gap-1.5 text-[15px] text-slate-600 dark:text-dark-text2">
          <Bot size={13} /> The bot picks this up from Task Management and reports back in the task's Activity.
        </p>
      )}
      {error && <p role="alert" className="text-[15px] text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn-secondary">
          Cancel
        </button>
        <button type="button" disabled={saving} onClick={() => void save()} className="btn-primary">
          {saving && <Loader2 size={13} className="animate-spin" />}
          {saving ? "Creating…" : "Create task"}
        </button>
      </div>
    </div>
  );
}
