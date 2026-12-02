import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
/**
 * Task board — built on the company's standard work-order card anatomy.
 *
 * The visual language is lifted from `workorders/WorkOrderKanban.tsx` so both
 * boards read as one product: the same glassmorphic card gradient, the same
 * accent hairline along the top edge, the same column chrome, and the same
 * avatar palette (`getAvatarColor`, imported rather than copied, so one person
 * keeps one colour across both boards). Priority pills come from
 * `workorders/WOSelectors.tsx`.
 *
 * Two places where this board deliberately differs, both for a reason:
 *
 * 1. `WO_STATUSES` has four states; the task lifecycle has seven, and they are
 *    not a superset. So the column tokens are declared here in the same shape
 *    as a WOSelectors `Opt`, using the same colour families.
 *
 * 2. The accent classes are written out in full rather than interpolated.
 *    WorkOrderKanban builds them as `via-${col.accent}-400/40`, and Tailwind
 *    only ships classes it can find as literal strings in the source — so those
 *    particular glows never actually render there. Spelling them out is what
 *    makes the effect appear.
 *
 * Drag-and-drop offers only the moves the server has already approved
 * (`allowed_transitions`, computed by the transition matrix). That is a
 * convenience: the drop still calls the same guarded endpoint, and a refusal is
 * surfaced by the panel rather than swallowed. `Blocked` is never a drop target
 * because going Blocked requires evidence, which is a form, not a gesture.
 */
import { useState } from "react";
import { Ban, Check, CheckSquare, ChevronRight, Clock, Lock, Paperclip, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { priorityMeta } from "../workorders/WOSelectors";
import { getAvatarColor } from "../workorders/WorkOrderKanban";
import type { ChecklistItem, Task, TaskStatus } from "../../store/taskTrackerApi";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";
import { STATUS_ORDER, TaskApiError, taskApi } from "../../store/taskTrackerApi";

/* Column chrome, mirroring the work-order board's token shape. `glow` is the
   hairline along a card's top edge; `fill` is the checklist meter. */
type ColumnToken = {
  label: string;
  dot: string;
  text: string;
  border: string;
  headerBg: string;
  ring: string;
  glow: string;
  fill: string;
};

const COLUMN_TOKENS: Record<TaskStatus, ColumnToken> = {
  "Not Started": {
    label: "Not Started",
    dot: "bg-slate-400",
    text: "text-slate-300",
    border: "border-slate-500/25",
    headerBg: "bg-gradient-to-b from-slate-500/[0.10] to-transparent",
    ring: "ring-slate-500/50",
    glow: "bg-gradient-to-r from-transparent via-slate-400/40 to-transparent",
    fill: "bg-gradient-to-r from-slate-500 to-slate-400",
  },
  "Work in Progress": {
    label: "In Progress",
    dot: "bg-sky-400",
    text: "text-sky-300",
    border: "border-sky-500/25",
    headerBg: "bg-gradient-to-b from-sky-500/[0.10] to-transparent",
    ring: "ring-sky-500/50",
    glow: "bg-gradient-to-r from-transparent via-sky-400/40 to-transparent",
    fill: "bg-gradient-to-r from-sky-500 to-cyan-400",
  },
  Blocked: {
    label: "Blocked",
    dot: "bg-red-400",
    text: "text-red-300",
    border: "border-red-500/25",
    headerBg: "bg-gradient-to-b from-red-500/[0.10] to-transparent",
    ring: "ring-red-500/50",
    glow: "bg-gradient-to-r from-transparent via-red-400/40 to-transparent",
    fill: "bg-gradient-to-r from-red-500 to-rose-400",
  },
  "Needs Approval": {
    label: "Needs Approval",
    dot: "bg-amber-400",
    text: "text-amber-300",
    border: "border-amber-500/25",
    headerBg: "bg-gradient-to-b from-amber-500/[0.10] to-transparent",
    ring: "ring-amber-500/50",
    glow: "bg-gradient-to-r from-transparent via-amber-400/40 to-transparent",
    fill: "bg-gradient-to-r from-amber-500 to-yellow-400",
  },
  Complete: {
    label: "Complete",
    dot: "bg-emerald-400",
    text: "text-emerald-300",
    border: "border-emerald-500/25",
    headerBg: "bg-gradient-to-b from-emerald-500/[0.10] to-transparent",
    ring: "ring-emerald-500/50",
    glow: "bg-gradient-to-r from-transparent via-emerald-400/40 to-transparent",
    fill: "bg-gradient-to-r from-emerald-500 to-cyan-400",
  },
  Approved: {
    label: "Approved",
    dot: "bg-teal-400",
    text: "text-teal-300",
    border: "border-teal-500/25",
    headerBg: "bg-gradient-to-b from-teal-500/[0.10] to-transparent",
    ring: "ring-teal-500/50",
    glow: "bg-gradient-to-r from-transparent via-teal-400/40 to-transparent",
    fill: "bg-gradient-to-r from-teal-500 to-emerald-400",
  },
  Error: {
    label: "Error",
    dot: "bg-rose-400",
    text: "text-rose-300",
    border: "border-rose-500/25",
    headerBg: "bg-gradient-to-b from-rose-500/[0.10] to-transparent",
    ring: "ring-rose-500/50",
    glow: "bg-gradient-to-r from-transparent via-rose-400/40 to-transparent",
    fill: "bg-gradient-to-r from-rose-500 to-red-400",
  },
};

/* Going Blocked needs a reason, a description, proof and an escalation owner —
   the block modal collects those. A drag cannot. */
const NO_DROP: TaskStatus[] = ["Blocked"];

/* The task vocabulary is capitalised (`Urgent`); WOSelectors keys on lowercase
   and calls the middle band `normal`. priorityMeta already maps `medium`, so
   lower-casing is all that is needed to land on the standard tokens. */
const priorityToken = (priority: string) => priorityMeta((priority || "").toLowerCase());

/* Standard card shell, straight from the work-order board. */
const CARD =
  "group relative bg-gradient-to-br from-white/[0.05] via-white/[0.03] to-white/[0.05] " +
  "border border-white/[0.08] rounded-xl backdrop-blur-md " +
  "shadow-[0_4px_16px_rgba(0,0,0,0.25)] hover:border-white/[0.18] " +
  "hover:shadow-[0_8px_24px_rgba(0,0,0,0.35)] hover:-translate-y-0.5 " +
  "transition-all duration-200";

const CHIP = "rounded-full border border-white/[0.06] bg-white/[0.04] px-2 py-0.5 text-[9px] font-bold";

interface Props {
  tasks: Task[];
  onOpen: (task: Task) => void;
  onMove: (task: Task, status: TaskStatus) => void;
  /** Manager/admin may add and remove checks; the assignee only ticks them. */
  canEditChecklist?: boolean;
  /** Lets the board refresh its counters after a tick. */
  onChanged?: () => void;
}

export default function TaskKanbanView({
  tasks,
  onOpen,
  onMove,
  canEditChecklist = false,
  onChanged,
}: Props) {
  const [dragging, setDragging] = useState<Task | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);

  /* Checklists are loaded when a card is expanded and cached per task — the
     same lazy pattern the work-order board uses for its subtasks, so a hundred
     collapsed cards cost nothing. */
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [checklists, setChecklists] = useState<Record<number, ChecklistItem[]>>({});
  const [loadingChecks, setLoadingChecks] = useState<Set<number>>(new Set());
  const [rowError, setRowError] = useState<Record<number, string>>({});
  const [addingFor, setAddingFor] = useState<number | null>(null);
  const [newCheck, setNewCheck] = useState("");

  const canDrop = (status: TaskStatus) =>
    dragging != null &&
    !NO_DROP.includes(status) &&
    (dragging.allowed_transitions || []).includes(status);

  const resetDrag = () => {
    setDragging(null);
    setDragOverCol(null);
  };

  const mark = (setter: typeof setLoadingChecks, taskId: number, on: boolean) =>
    setter((current) => {
      const next = new Set(current);
      if (on) next.add(taskId);
      else next.delete(taskId);
      return next;
    });

  const loadChecklist = async (taskId: number) => {
    mark(setLoadingChecks, taskId, true);
    try {
      const detail = await taskApi.detail(taskId);
      setChecklists((current) => ({ ...current, [taskId]: detail.checklist || [] }));
      setRowError((current) => ({ ...current, [taskId]: "" }));
    } catch (err) {
      setRowError((current) => ({
        ...current,
        [taskId]: err instanceof Error ? err.message : "Could not load the checks",
      }));
    } finally {
      mark(setLoadingChecks, taskId, false);
    }
  };

  const toggleExpand = (task: Task) => {
    const open = expanded.has(task.id);
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.delete(task.id);
      else next.add(task.id);
      return next;
    });
    if (!open && !checklists[task.id]) loadChecklist(task.id);
  };

  /* A tick goes through the same guarded endpoint the popup uses. An item that
     needs proof is refused with 422 — the card cannot attach a file, so it says
     so and points at the task rather than pretending the tick worked. */
  const toggleCheck = async (task: Task, item: ChecklistItem) => {
    setRowError((current) => ({ ...current, [task.id]: "" }));
    if (!item.is_completed && item.requires_proof && !item.evidence_id) {
      setRowError((current) => ({
        ...current,
        [task.id]: `“${item.label}” needs proof — open the task to attach it.`,
      }));
      return;
    }
    try {
      const result = await taskApi.toggleChecklist(
        task.id,
        item.id,
        !item.is_completed,
        item.evidence_id,
      );
      setChecklists((current) => ({ ...current, [task.id]: result.checklist }));
      onChanged?.();
    } catch (err) {
      setRowError((current) => ({
        ...current,
        [task.id]:
          err instanceof TaskApiError
            ? err.isFixable
              ? err.missing[0]
              : err.message
            : "Could not update that check",
      }));
    }
  };

  const addCheck = async (task: Task) => {
    const label = newCheck.trim();
    if (!label) return;
    try {
      await taskApi.addChecklistItem(task.id, { label, is_mandatory: true });
      setNewCheck("");
      setAddingFor(null);
      await loadChecklist(task.id);
      onChanged?.();
    } catch (err) {
      setRowError((current) => ({
        ...current,
        [task.id]: err instanceof Error ? err.message : "Could not add that check",
      }));
    }
  };

  const removeCheck = async (task: Task, item: ChecklistItem) => {
    try {
      const result = await taskApi.deleteChecklistItem(task.id, item.id);
      setChecklists((current) => ({ ...current, [task.id]: result.checklist }));
      onChanged?.();
    } catch (err) {
      setRowError((current) => ({
        ...current,
        [task.id]: err instanceof Error ? err.message : "Could not remove that check",
      }));
    }
  };

  return (
    <div className="flex-1 overflow-x-auto overflow-y-hidden">
      <div className="flex h-full min-w-max gap-3 p-3">
        {STATUS_ORDER.map((status) => {
          const col = COLUMN_TOKENS[status];
          const column = tasks.filter((task) => task.status === status);
          const droppable = canDrop(status);
          const isDragTarget = dragOverCol === status && droppable;
          const blockedTarget = dragging != null && NO_DROP.includes(status);

          return (
            <section
              key={status}
              onDragOver={(e) => {
                if (!droppable) return;
                e.preventDefault();
                setDragOverCol(status);
              }}
              onDragLeave={() =>
                setDragOverCol((current) => (current === status ? null : current))
              }
              onDrop={(e) => {
                e.preventDefault();
                if (dragging && droppable) onMove(dragging, status);
                resetDrag();
              }}
              className={`flex-none w-72 flex flex-col rounded-2xl border backdrop-blur-sm transition-all
                ${
                  isDragTarget
                    ? `border-white/[0.06] bg-white/[0.04] ring-2 ${col.ring}`
                    : dragging && !droppable
                      ? "border-white/[0.04] bg-white/[0.01] opacity-60"
                      : "border-white/[0.06] bg-white/[0.02]"
                }`}
            >
              {/* ── Column header ─────────────────────────────── */}
              <header
                className={`px-3.5 py-3 border-b border-white/[0.06] rounded-t-2xl
                            flex items-center justify-between ${col.headerBg}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`h-2 w-2 rounded-full ${col.dot} shadow-[0_0_8px_currentColor]`} />
                  <h3 className={`text-[11px] font-bold uppercase tracking-wider truncate ${col.text}`}>
                    {col.label}
                  </h3>
                </div>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border
                              ${col.border} ${col.text} bg-white/[0.03] tabular-nums`}
                >
                  {column.length}
                </span>
              </header>

              {blockedTarget && (
                <p className="px-3.5 py-1.5 text-[9px] font-medium text-amber-300 border-b border-white/[0.06]">
                  Blocking needs evidence — open the task and use “Report blocker”.
                </p>
              )}

              {/* ── Cards ─────────────────────────────────────── */}
              <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-2">
                {column.map((task) => {
                  const priorityLabel = cleanTaskPriorityText(task.priority);
                  const priority = priorityToken(priorityLabel);
                  const checks = task.checklist_total ?? 0;
                  const done = task.checklist_done ?? 0;
                  const proofs = task.evidence_count ?? 0;
                  const assignee = task.assignee_name || "";
                  const draggable = (task.allowed_transitions || []).length > 0;
                  const isExpanded = expanded.has(task.id);
                  const items = checklists[task.id];
                  const loading = loadingChecks.has(task.id);
                  const error = rowError[task.id];
                  const locked = task.status === "Approved";

                  return (
                    <article
                      key={task.id}
                      draggable={draggable}
                      onDragStart={() => setDragging(task)}
                      onDragEnd={resetDrag}
                      className={`${CARD} ${draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"}`}
                    >
                      {/* Accent hairline along the top edge */}
                      <div
                        className={`pointer-events-none absolute inset-x-3 top-0 h-px ${col.glow}`}
                      />

                      <div className="p-3" onClick={() => onOpen(task)}>
                        {/* ── Header: store · department · priority ── */}
                        <div className="flex items-center gap-1.5 mb-2">
                          {task.tag_store && (
                            <span className={`${CHIP} text-dark-text2 uppercase tracking-wider`}>
                              {task.tag_store}
                            </span>
                          )}
                          {task.department_name && (
                            <span className="text-[9px] font-medium text-dark-text3 truncate">
                              {task.department_name}
                            </span>
                          )}
                          <span className="flex-1" />
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5
                                        text-[9px] font-semibold uppercase shrink-0
                                        ${priority.subtleBg} ${priority.subtleBorder} ${priority.subtleText}`}
                            title={`Priority: ${priorityLabel}`}
                          >
                            {priorityLabel}
                          </span>
                        </div>

                        {/* ── Body: id + title ───────────────────── */}
                        <div className="flex justify-between items-start gap-2 mb-2">
                          <h4 className="font-bold text-sm text-dark-text line-clamp-2 leading-snug group-hover:text-white transition-colors">
                            {task.title}
                          </h4>
                          <span className="text-[9px] font-mono text-dark-text3 bg-white/[0.04] px-1.5 py-0.5 rounded shrink-0 border border-white/[0.06]">
                            {task.display_id}
                          </span>
                        </div>

                        {/* Open blocker gets its own line — it is why the card is stuck */}
                        {task.open_blocker && (
                          <p className="mb-2 flex items-start gap-1 rounded-md border border-red-500/20 bg-red-500/[0.07] px-2 py-1 text-[9px] font-medium text-red-300">
                            <Ban size={10} className="mt-px shrink-0" />
                            <span className="line-clamp-2">{task.open_blocker}</span>
                          </p>
                        )}

                        {/* §13 — a card whose data failed to sync says so */}
                        {task.sync_status !== "Synced" && (
                          <p className="mb-2 flex items-center gap-1 rounded-md border border-amber-500/20 bg-amber-500/[0.07] px-2 py-1 text-[9px] font-medium text-amber-300">
                            <ShieldAlert size={10} className="shrink-0" />
                            {task.sync_status}
                          </p>
                        )}

                        {/* ── Checklist meter ────────────────────── */}
                        {checks > 0 && (
                          <div className="mt-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2 py-1.5">
                            <div className="mb-1 flex items-center justify-between gap-2 text-[9px] font-bold">
                              <span className="flex items-center gap-1 text-dark-text3">
                                <CheckSquare size={9} />
                                Checks
                              </span>
                              <span
                                className={
                                  done === checks ? "text-emerald-300" : "text-dark-text3"
                                }
                              >
                                {done}/{checks}
                                {task.checklist_mandatory_open
                                  ? ` · ${task.checklist_mandatory_open} required left`
                                  : ""}
                              </span>
                            </div>
                            <div className="h-1 overflow-hidden rounded-full bg-white/[0.08]">
                              <div
                                className={`h-full rounded-full ${col.fill} shadow-[0_0_6px_currentColor] transition-all`}
                                style={{ width: `${Math.round((done / checks) * 100)}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {/* ── Footer: assignee · proof · due ─────── */}
                        <div className="mt-2 flex items-center gap-1.5 border-t border-white/[0.05] pt-2">
                          {assignee ? (
                            <span
                              className="flex min-w-0 items-center gap-1.5"
                              title={`Assigned to ${assignee}`}
                            >
                              <span
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full
                                            border text-[9px] font-black ${getAvatarColor(assignee)}`}
                              >
                                {assignee.charAt(0).toUpperCase()}
                              </span>
                              <span className="truncate text-[10px] font-medium text-dark-text2">
                                {assignee.split(" ")[0]}
                              </span>
                            </span>
                          ) : (
                            <span className="text-[10px] font-medium text-amber-300">Unassigned</span>
                          )}

                          <span className="flex-1" />

                          {proofs > 0 && (
                            <span
                              className="flex items-center gap-1 rounded border border-white/[0.06] bg-white/[0.04] px-1.5 py-0.5 text-[9px] font-bold text-dark-text3"
                              title={`${proofs} proof attachment${proofs === 1 ? "" : "s"}`}
                            >
                              <Paperclip size={10} />
                              {proofs}
                            </span>
                          )}

                          {task.due_date && (
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[9px] font-semibold whitespace-nowrap
                                ${
                                  task.is_overdue
                                    ? "border-rose-500/40 bg-rose-500/15 text-rose-300 shadow-[0_0_8px_rgba(244,63,94,0.25)]"
                                    : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                }`}
                              title={
                                task.is_overdue
                                  ? `${task.days_overdue} day(s) overdue`
                                  : `Due ${task.due_date}`
                              }
                            >
                              <Clock size={9} />
                              {task.is_overdue
                                ? `${task.days_overdue}d late`
                                : new Date(`${task.due_date}T00:00:00`).toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                  })}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* ── Checks expand row — always on every card ───── */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleExpand(task);
                        }}
                        className="w-full px-3 py-1.5 border-t border-white/[0.05] flex items-center gap-1.5
                                   text-[10px] text-dark-text3 hover:text-dark-text hover:bg-white/[0.03]
                                   transition-colors"
                      >
                        <ChevronRight
                          size={11}
                          className={`transition-transform duration-200 ${isExpanded ? "rotate-90" : ""}`}
                        />
                        {checks > 0 ? (
                          <>
                            <span className="font-medium">
                              {checks} subtask{checks > 1 ? "s" : ""}
                            </span>
                            <span className="text-dark-text3">·</span>
                            <span className="tabular-nums">
                              {done}/{checks} done
                            </span>
                          </>
                        ) : (
                          <span className="font-medium">Subtasks</span>
                        )}
                        <span className="ml-auto text-[9px] italic text-dark-text3 opacity-60">
                          {isExpanded ? "hide" : "view"}
                        </span>
                      </button>

                      {/* ── Expanded checklist ─────────────────────────── */}
                      {isExpanded && (
                        <div
                          className="px-3 pt-1.5 pb-2 space-y-2 border-t border-white/[0.05] bg-white/[0.015]"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {error && (
                            <p className="rounded-md border border-amber-500/25 bg-amber-500/[0.08] px-2 py-1 text-[9px] font-medium text-amber-300">
                              {error}
                            </p>
                          )}

                          {<PageLoadingBoundary compact loading={!!(loading && !items)} skeleton={<BodySkeleton name="Task Kanban View" kind="list" rows={4} />}>{loading && !items ? null : !items || items.length === 0 ? (
                            <p className="py-1 text-center text-[10px] italic text-dark-text3">
                              No subtasks yet
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {items.map((item) => {
                                const needsProof = Boolean(item.requires_proof) && !item.evidence_id;
                                return (
                                  <div
                                    key={item.id}
                                    className="group/sub rounded-lg border border-white/[0.05] bg-white/[0.02]
                                               px-2 py-1.5 transition-colors hover:border-white/[0.12]
                                               hover:bg-white/[0.04]"
                                  >
                                    <div className="flex items-center justify-between gap-1.5">
                                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => toggleCheck(task, item)}
                                          disabled={locked}
                                          aria-label={
                                            item.is_completed
                                              ? `Un-tick ${item.label}`
                                              : `Tick ${item.label}`
                                          }
                                          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border
                                                      transition-all disabled:opacity-40
                                            ${
                                              item.is_completed
                                                ? "border-indigo-500 bg-indigo-500 shadow-[0_0_6px_rgba(99,102,241,0.5)]"
                                                : needsProof
                                                  ? "border-amber-500/50 hover:border-amber-400"
                                                  : "border-white/25 hover:border-indigo-500"
                                            }`}
                                        >
                                          {item.is_completed ? (
                                            <Check size={9} className="text-white" />
                                          ) : needsProof ? (
                                            <Lock size={7} className="text-amber-400" />
                                          ) : null}
                                        </button>
                                        <span
                                          className={`flex-1 truncate text-[11px] font-medium leading-snug ${
                                            item.is_completed
                                              ? "text-dark-text3 line-through"
                                              : "text-white"
                                          }`}
                                          title={item.label}
                                        >
                                          {item.label}
                                        </span>
                                      </div>
                                      {canEditChecklist && !locked && (
                                        <button
                                          type="button"
                                          onClick={() => removeCheck(task, item)}
                                          title="Delete subtask"
                                          className="shrink-0 rounded p-1 text-dark-text3 opacity-80 transition-colors
                                                     hover:text-rose-400 group-hover/sub:opacity-100"
                                        >
                                          <Trash2 size={11} />
                                        </button>
                                      )}
                                    </div>

                                    {/* Pin row — what this check demands */}
                                    <div className="flex flex-wrap items-center gap-1 pl-5 pt-1">
                                      <span
                                        className={`rounded border px-1.5 py-0.5 text-[8.5px] font-semibold uppercase ${
                                          item.is_mandatory
                                            ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                            : "border-slate-500/30 bg-slate-500/10 text-slate-400"
                                        }`}
                                      >
                                        {item.is_mandatory ? "Required" : "Optional"}
                                      </span>
                                      {item.requires_proof ? (
                                        <span
                                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[8.5px] font-semibold uppercase ${
                                            item.evidence_id
                                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                              : "border-indigo-500/30 bg-indigo-500/10 text-indigo-300"
                                          }`}
                                          title={
                                            item.evidence_id
                                              ? "Proof attached"
                                              : "Needs proof before it can be ticked"
                                          }
                                        >
                                          <Paperclip size={8} />
                                          {item.evidence_id ? "Proof ✓" : "Proof"}
                                        </span>
                                      ) : null}
                                      {item.is_completed && item.completed_at && (
                                        <span className="text-[8.5px] text-dark-text3">
                                          {new Date(item.completed_at).toLocaleDateString("en-US", {
                                            month: "short",
                                            day: "numeric",
                                          })}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}</PageLoadingBoundary>}

                          {/* ── Add a check (management only) ──────────── */}
                          {canEditChecklist && !locked && (
                            <div className="pt-1">
                              {addingFor === task.id ? (
                                <div className="space-y-1.5 rounded-lg border border-indigo-500/30 bg-indigo-950/30 p-2">
                                  <input
                                    type="text"
                                    value={newCheck}
                                    onChange={(e) => setNewCheck(e.target.value)}
                                    placeholder="Subtask title…"
                                    autoFocus
                                    className="w-full rounded border border-white/15 bg-black/40 px-2 py-1
                                               text-[10px] text-white outline-none focus:border-indigo-400"
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") addCheck(task);
                                      if (e.key === "Escape") {
                                        setAddingFor(null);
                                        setNewCheck("");
                                      }
                                    }}
                                  />
                                  <div className="flex items-center justify-between text-[9px] text-indigo-300">
                                    <span>Press Enter to add</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAddingFor(null);
                                        setNewCheck("");
                                      }}
                                      className="text-dark-text3 hover:text-white"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingFor(task.id);
                                    setNewCheck("");
                                  }}
                                  className="flex w-full items-center justify-center gap-1 rounded border border-dashed
                                             border-indigo-500/25 bg-indigo-500/[0.06] py-1 text-[10px] font-semibold
                                             text-indigo-300 transition-all hover:bg-indigo-500/15 hover:text-indigo-200"
                                >
                                  <Plus size={10} /> Add subtask
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}

                {column.length === 0 && (
                  <p className="py-6 text-center text-[10px] font-medium text-dark-text3">
                    {isDragTarget ? "Drop to move here" : "Nothing here"}
                  </p>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
