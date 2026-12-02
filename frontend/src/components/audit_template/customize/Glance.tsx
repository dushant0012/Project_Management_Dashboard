/* Work at a glance for pages that are not Task Management's (the Audit Template and the pages linked to it):
   a due countdown, one coloured light, the next open step and a progress bar on a Board card or Sheet row.
   Same markup as Task Template's TaskExtras, so design.css shows each part only when Customize turns it on. */
import { CornerDownRight } from "lucide-react";

const DAY = 86_400_000;

/** "2d late", "Due today", "In 3d" for a date within a week of today; null when it is far off or the work is finished. */
export function countdownOf(date: string | null | undefined, finished = false): { text: string; tone: "late" | "today" | "soon" } | null {
  if (!date || finished) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(`${date.slice(0, 10)}T00:00:00`).getTime() - today.getTime()) / DAY);
  if (Number.isNaN(days) || days > 7) return null;
  if (days < 0) return { text: `${-days}d late`, tone: "late" };
  if (days === 0) return { text: "Due today", tone: "today" };
  return { text: days === 1 ? "Due tomorrow" : `In ${days}d`, tone: "soon" };
}

export type GlanceProps = {
  row?: boolean;
  due?: { text: string; tone: "late" | "today" | "soon" } | null;
  light?: { text: string; color: string } | null;
  next?: string | null;
  steps?: { done: number; total: number } | null;
};

export function Glance({ row = false, due, light, next, steps }: GlanceProps) {
  // The bar shows once there is progress to show; "0/5" already says nothing is done.
  const progress = Boolean(steps && steps.total > 0 && steps.done > 0);
  if (!due && !light && !next && !(progress && !row)) return null;
  return (
    <span className={`td-x${row ? " row" : ""}`}>
      {due && <span className={`td-x-due ${due.tone}`}>{due.text}</span>}
      {light && (
        <span className="td-x-lights">
          <span className="td-x-light" title={light.text} style={{ ["--l" as string]: light.color }}><i aria-hidden />{light.text}</span>
        </span>
      )}
      {!row && next && <span className="td-x-next"><CornerDownRight size={12} aria-hidden />{next}</span>}
      {!row && progress && steps && (
        <span className="td-x-progress" role="img" aria-label={`${steps.done} of ${steps.total} subtasks done`}>
          <i style={{ width: `${Math.round((steps.done / steps.total) * 100)}%` }} />
        </span>
      )}
    </span>
  );
}
