import { CheckCircle2, ClipboardList, Clock3, UserCheck } from "lucide-react";
import type { WorkOrderOut } from "../../types/workOrders";

interface Props {
  assignment?: WorkOrderOut;
  onAssign: () => void;
  compact?: boolean;
}

const STATUS_LABELS: Record<string, string> = {
  open: "Open",
  in_progress: "In Progress",
  on_hold: "On Hold",
  completed: "Completed",
};

const STATUS_STYLES: Record<string, string> = {
  open: "border-indigo-500/25 bg-indigo-500/10 text-indigo-300",
  in_progress: "border-blue-500/25 bg-blue-500/10 text-blue-300",
  on_hold: "border-amber-500/25 bg-amber-500/10 text-amber-300",
  completed: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
};

function assigneeLabel(workOrder: WorkOrderOut): string {
  const names = workOrder.assignees || [];
  if (names.length === 0) return "Unassigned";
  if (names.length === 1) return names[0].name;
  return `${names[0].name} +${names.length - 1}`;
}

export default function AdsAssignmentControl({ assignment, onAssign, compact = false }: Props) {
  if (!assignment) {
    return (
      <button
        onClick={onAssign}
        className={compact
          ? "shrink-0 p-1 rounded text-emerald-400 hover:bg-emerald-500/15 transition-colors"
          : "shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 text-[9.5px] text-emerald-400 hover:bg-emerald-500/20 transition-colors font-semibold"
        }
        title="Assign this item as a work order"
      >
        <ClipboardList size={compact ? 11 : 10} />
        {!compact && "Assign Task"}
      </button>
    );
  }

  const status = assignment.status || "open";
  const StatusIcon = status === "completed" ? CheckCircle2 : status === "in_progress" ? Clock3 : UserCheck;
  const label = `${assigneeLabel(assignment)} · ${STATUS_LABELS[status] || status}`;

  return (
    <a
      href="/work-orders"
      className={`shrink-0 inline-flex items-center gap-1.5 rounded-md border font-semibold transition-colors hover:brightness-125 ${
        compact ? "px-1.5 py-1 text-[9px]" : "px-2 py-1 text-[9.5px]"
      } ${STATUS_STYLES[status] || STATUS_STYLES.open}`}
      title={`${assignment.display_id}: ${assignment.title}`}
    >
      <StatusIcon size={compact ? 10 : 11} />
      <span className="max-w-[130px] truncate">{label}</span>
    </a>
  );
}
