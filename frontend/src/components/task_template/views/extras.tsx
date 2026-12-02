/* Work at a glance on a Board card or Sheet row: traffic lights, next action, progress and a due
   countdown. Each part is hidden unless Task Template › Customize publishes it (design.css). */
import { CornerDownRight } from "lucide-react";
import { taskStatusLevel } from "../../task_management/ui";
import type { BoardTask } from "../../task_management/model";

const DAY = 86_400_000;
function countdown(task: BoardTask): { text: string; tone: "late" | "today" | "soon" } | null {
  if (!task.due_date || taskStatusLevel(task) === "Done") return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(`${task.due_date.slice(0, 10)}T00:00:00`).getTime() - today.getTime()) / DAY);
  if (Number.isNaN(days) || days > 7) return null;
  if (days < 0) return { text: `${-days}d late`, tone: "late" };
  if (days === 0) return { text: "Due today", tone: "today" };
  return { text: days === 1 ? "Due tomorrow" : `In ${days}d`, tone: "soon" };
}

export function TaskExtras({ task, row = false }: { task: BoardTask; row?: boolean }) {
  const lights = task.traffic_lights ?? [];
  const due = countdown(task);
  const total = task.steps_total ?? 0;
  // The bar shows once there is progress to show; "0/5" under the card already says nothing is done.
  const progress = total > 0 && task.steps_done > 0;
  if (!lights.length && !task.next_action && !due && !(progress && !row)) return null;
  return (
    <span className={`td-x${row ? " row" : ""}`}>
      {due && <span className={`td-x-due ${due.tone}`}>{due.text}</span>}
      {lights.length > 0 && (
        <span className="td-x-lights">
          {lights.map((light) => <span key={light.id} className="td-x-light" title={light.text} style={{ ["--l" as string]: light.color }}><i aria-hidden />{light.text}</span>)}
        </span>
      )}
      {!row && task.next_action && <span className="td-x-next"><CornerDownRight size={12} aria-hidden />{task.next_action}</span>}
      {!row && progress && (
        <span className="td-x-progress" role="img" aria-label={`${task.steps_done} of ${total} subtasks done`}>
          <i style={{ width: `${Math.round((task.steps_done / total) * 100)}%` }} />
        </span>
      )}
    </span>
  );
}
