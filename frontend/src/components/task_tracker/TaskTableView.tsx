import ColorableTable from "../table/ColorableTable";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
/**
 * Dense table view — the default, because a manager scanning forty tasks needs
 * rows, not cards.
 *
 * State is encoded in shape as well as colour: an overdue row carries a red
 * left edge and a day count, so "needs attention" reads before any text does.
 */
import { AlertTriangle, ArrowDown, ArrowUp, Ban, Paperclip } from "lucide-react";
import type { Task } from "../../store/taskTrackerApi";
import { PRIORITY_STYLE, STATUS_STYLE, SYNC_STYLE, formatDate } from "../../store/taskTrackerApi";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";

const PILL = "inline-block px-1.5 py-0.5 text-[9px] rounded border whitespace-nowrap";
const TH =
  "text-left px-2 py-1.5 text-[10px] uppercase tracking-wider text-dark-text3 font-medium " +
  "border-b border-dark-border bg-dark-bg2 sticky top-0 z-10 whitespace-nowrap";

type SortKey = "due_date" | "priority" | "status" | "updated_at" | "title";

interface Props {
  tasks: Task[];
  loading: boolean;
  sort: string;
  direction: "asc" | "desc";
  onSort: (key: SortKey) => void;
  onOpen: (task: Task) => void;
}

export default function TaskTableView({ tasks, loading, sort, direction, onSort, onOpen }: Props) {
  const header = (label: string, key?: SortKey, extra = "") => (
    <th
      className={`${TH} ${key ? "cursor-pointer hover:text-dark-text select-none" : ""} ${extra}`}
      onClick={key ? () => onSort(key) : undefined}
    >
      <span className="inline-flex items-center gap-1">
        {label}
        {key === sort &&
          (direction === "asc" ? (
            <ArrowUp className="w-2.5 h-2.5" />
          ) : (
            <ArrowDown className="w-2.5 h-2.5" />
          ))}
      </span>
    </th>
  );

  if (!loading && tasks.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center p-8 gap-1">
        <p className="text-sm text-dark-text2">No tasks match these filters.</p>
        <p className="text-[11px] text-dark-text3">
          Clear a filter, or create a task to get started.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto">
      <ColorableTable id="TaskTableView-1"><table className="w-full border-collapse min-w-[1080px]">
        <thead>
          <tr>
            {header("Task ID")}
            {header("Title", "title", "w-[26%]")}
            {header("Status", "status")}
            {header("Priority", "priority")}
            {header("Assignee")}
            {header("Due", "due_date")}
            {header("Department")}
            {header("Store")}
            {header("Process")}
            {header("Data")}
            {header("Updated", "updated_at")}
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr
              key={task.id}
              onClick={() => onOpen(task)}
              className={`cursor-pointer border-b border-dark-border/50 hover:bg-dark-bg3/50 transition-colors
                          ${task.is_overdue ? "bg-red-500/[0.04]" : ""} h-10`}
            >
              <td className="px-2 py-2 align-top">
                <span
                  className={`text-[10px] font-mono tabular-nums pl-1.5 border-l-2 ${
                    task.is_overdue ? "border-red-500 text-red-300" : "border-transparent text-dark-text3"
                  }`}
                >
                  {task.display_id}
                </span>
              </td>

              <td className="px-2 py-2 align-top">
                <div className="text-[11px] text-dark-text leading-snug line-clamp-2">{task.title}</div>
                <div className="flex items-center gap-2 mt-0.5">
                  {task.sop_version && (
                    <span className="text-[9px] text-dark-text3">SOP v{task.sop_version}</span>
                  )}
                  {task.open_blocker && (
                    <span className="text-[9px] text-red-300 inline-flex items-center gap-0.5">
                      <Ban className="w-2.5 h-2.5" />
                      {task.open_blocker}
                    </span>
                  )}
                </div>
              </td>

              <td className="px-2 py-2 align-top">
                <span className={`${PILL} ${STATUS_STYLE[task.status]}`}>{task.status}</span>
              </td>

              <td className="px-2 py-2 align-top">
                <span className={`${PILL} ${PRIORITY_STYLE[cleanTaskPriorityText(task.priority)]}`}>
                  {cleanTaskPriorityText(task.priority)}
                </span>
              </td>

              <td className="px-2 py-2 align-top text-[10px] text-dark-text2">
                {task.assignee_name || <span className="text-amber-300">Unassigned</span>}
              </td>

              <td className="px-2 py-2 align-top whitespace-nowrap">
                <span
                  className={`text-[10px] tabular-nums ${
                    task.is_overdue ? "text-red-300 font-medium" : "text-dark-text2"
                  }`}
                >
                  {formatDate(task.due_date)}
                </span>
                {task.is_overdue && (
                  <span className="ml-1 text-[9px] text-red-300 inline-flex items-center gap-0.5">
                    <AlertTriangle className="w-2.5 h-2.5" />
                    {task.days_overdue}d
                  </span>
                )}
              </td>

              <td className="px-2 py-2 align-top text-[10px] text-dark-text3">
                {task.department_name || "—"}
              </td>
              <td className="px-2 py-2 align-top text-[10px] text-dark-text3">
                {task.tag_store || "—"}
              </td>
              <td className="px-2 py-2 align-top text-[10px] text-dark-text3">
                {task.tag_process || "—"}
              </td>

              <td className="px-2 py-2 align-top">
                {task.sync_status !== "Synced" ? (
                  <span className={`${PILL} ${SYNC_STYLE[task.sync_status]}`}>{task.sync_status}</span>
                ) : (
                  <span className="text-[10px] text-dark-text3">OK</span>
                )}
              </td>

              <td className="px-2 py-2 align-top text-[10px] text-dark-text3 whitespace-nowrap">
                {formatDate(task.updated_at)}
              </td>
            </tr>
          ))}
        </tbody>
      </table></ColorableTable>

      {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<BodySkeleton name="tasks" kind="list" rows={3} />}>{null}</PageLoadingBoundary>}
    </div>
  );
}

/** Shared by the kanban card so both views describe attachments identically. */
export function AttachmentHint({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="text-[9px] text-dark-text3 inline-flex items-center gap-0.5">
      <Paperclip className="w-2.5 h-2.5" />
      {count}
    </span>
  );
}
