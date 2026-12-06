/**
 * A page's tasks as a sheet, in the dashboard's own look (same font, same
 * table as the subtask sheet). Every cell that can change is changed in place;
 * clicking the task's name opens its main pop-up.
 */
import type { BoardTask } from "../../components/task_management/model";

export const TASK_STATUSES = ["Not Started", "Working on it", "Stuck", "review", "Done"] as const;
const STATUS_EMOJI: Record<string, string> = { Open: "⚪", "Not Started": "⚪", "Working on it": "🔨", Stuck: "🚧", review: "👀", Done: "✅" };
const STATUS_NAME: Record<string, string> = { review: "Needs review" };
const PRIO_EMOJI: Record<string, string> = { Urgent: "🔥", High: "🔴", Medium: "🟡", Low: "🟢" };

export const taskIsDone = (t: BoardTask) => (t.manual_status ?? "").toLowerCase() === "done" || /^done$/i.test(t.board_list ?? "");
const statusOf = (t: BoardTask) => (taskIsDone(t) ? "Done" : t.manual_status || "Not Started");

const th = "whitespace-nowrap border-b border-dark-border bg-dark-bg3/60 px-3 py-2 text-left text-[13px] font-bold uppercase tracking-wide text-dark-text3";
const td = "whitespace-nowrap border-b border-dark-border/60 px-3 py-2 text-[15px] text-dark-text2";
const cell = "h-8 max-w-full rounded-md border border-transparent bg-transparent px-1.5 text-[15px] text-dark-text outline-none hover:border-dark-border focus:border-dark-accent/60 disabled:opacity-60";

export function TaskSheet({ tasks, people, canEdit, onOpen, onPatch }: {
  tasks: BoardTask[];
  people: string[];
  canEdit: boolean;
  onOpen: (id: number) => void;
  onPatch: (task: BoardTask, patch: { status?: string; priority?: string; assigned_user?: string; due_date?: string }) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {["Task", "Who", "Status", "Priority", "Due", "Subtasks"].map((h) => <th key={h} className={th}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => {
            const status = statusOf(t);
            const pct = t.steps_total ? Math.round((t.steps_done / t.steps_total) * 100) : 0;
            const who = t.assigned_user ?? "";
            return (
              <tr key={t.id} className={`hover:bg-dark-bg3/40 ${taskIsDone(t) ? "opacity-60" : ""}`}>
                <td className={`${td} max-w-[420px]`}>
                  <button type="button" onClick={() => onOpen(t.id)} className="block max-w-full truncate text-left font-medium text-dark-text hover:text-dark-accent" title={t.image_label ?? ""}>
                    {t.image_label || `Task #${t.id}`}
                  </button>
                </td>
                <td className={td}>
                  <select value={who} disabled={!canEdit} onChange={(e) => onPatch(t, { assigned_user: e.target.value })} className={cell} aria-label="Who does it">
                    <option value="">👤 Nobody yet</option>
                    {[...new Set([who, ...people].filter(Boolean))].map((p) => <option key={p} value={p}>👤 {p}</option>)}
                  </select>
                </td>
                <td className={td}>
                  <select value={status} disabled={!canEdit} onChange={(e) => onPatch(t, { status: e.target.value })} className={cell} aria-label="Status">
                    {[...new Set([status, ...TASK_STATUSES])].map((s) => <option key={s} value={s}>{STATUS_EMOJI[s] ?? "⚪"} {STATUS_NAME[s] ?? s}</option>)}
                  </select>
                </td>
                <td className={td}>
                  <select value={t.priority ?? ""} disabled={!canEdit} onChange={(e) => onPatch(t, { priority: e.target.value })} className={cell} aria-label="Priority">
                    <option value="">⚪ No priority</option>
                    {["Urgent", "High", "Medium", "Low"].map((p) => <option key={p} value={p}>{PRIO_EMOJI[p]} {p}</option>)}
                  </select>
                </td>
                <td className={td}>
                  <input type="date" value={t.due_date ?? ""} disabled={!canEdit} onChange={(e) => onPatch(t, { due_date: e.target.value })} className={`${cell} w-[140px]`} aria-label="Due" />
                </td>
                <td className={td}>
                  <span className="inline-flex items-center gap-2 tabular-nums">
                    <span className="h-1.5 w-16 overflow-hidden rounded-full bg-dark-bg3"><span className="block h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} /></span>
                    {t.steps_done}/{t.steps_total}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
