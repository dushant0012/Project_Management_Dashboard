import { PopupHeader } from "../ui/PopupHeader";
import { ProductTabIcon } from "../products/ProductPopupHeader";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import BodySkeleton from "../loading/BodySkeleton";
/**
 * Task detail popup (doc §4, §7, §12, §13, §16, §19).
 *
 * Which tabs exist is decided by the server: the response carries a `sections`
 * array, and a section the caller may not see is never queried, so its data is
 * not in the payload at all. Nothing here hides anything — there is nothing to
 * hide.
 *
 * The same is true of the action buttons: `allowed_transitions` comes from the
 * backend's transition matrix. Duplicating that matrix in React would mean two
 * copies of the policy, and two copies drift.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Ban, Calendar, CheckCircle2, Circle, ExternalLink, History, Link2, ListChecks, Paperclip, ShieldCheck, Trash2, Upload, User, X } from "lucide-react";
import type {
  ChecklistItem,
  DirectoryUser,
  EvidenceKind,
  FilterMeta,
  TaskDetail,
  TaskStatus,
} from "../../store/taskTrackerApi";
import {
  EVIDENCE_LABEL,
  PRIORITY_STYLE,
  STATUS_STYLE,
  SYNC_STYLE,
  TaskApiError,
  describeAction,
  formatDate,
  formatDateTime,
  taskApi,
} from "../../store/taskTrackerApi";
import BlockTaskModal from "./BlockTaskModal";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";

type Tab = "overview" | "checklist" | "evidence" | "escalation" | "history";

const TAB_META: Record<Tab, { label: string; icon: typeof ListChecks }> = {
  overview: { label: "Overview", icon: ShieldCheck },
  checklist: { label: "Checklist", icon: ListChecks },
  evidence: { label: "Evidence", icon: Paperclip },
  escalation: { label: "Blockers", icon: Ban },
  history: { label: "History", icon: History },
};

const FIELD =
  "w-full bg-dark-bg3 border border-dark-border rounded px-2 py-1.5 text-[11px] text-dark-text " +
  "placeholder-dark-text3 outline-none focus:border-dark-accent";

interface Props {
  taskId: number;
  meta: FilterMeta;
  users: DirectoryUser[];
  onClose: () => void;
  onChanged: () => void;
}

export default function TaskDetailsModal({ taskId, meta, users, onClose, onChanged }: Props) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [conflict, setConflict] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);

  /* One frame of "closed" before flipping to "open" is what gives the 3D entry
     something to animate from — mounting straight into the final transform
     would show no motion at all. */
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("collapseSidebar"));
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  /* Cursor spotlight: the shell reads --tt-mx / --tt-my in CSS. Written to the
     node directly rather than through state so a mouse move never re-renders
     the whole modal. */
  const shellRef = useRef<HTMLDivElement>(null);
  const handleMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const node = shellRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    node.style.setProperty("--tt-mx", `${event.clientX - rect.left}px`);
    node.style.setProperty("--tt-my", `${event.clientY - rect.top}px`);
  };

  const load = useCallback(async () => {
    try {
      const data = await taskApi.detail(taskId);
      setDetail(data);
      setConflict(false);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : "Could not load this task"]);
    }
  }, [taskId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !blockOpen) onClose();
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose, blockOpen]);

  /* Every mutation funnels through here so a version conflict is handled once:
     reload, tell the user, and let them look at the current truth. */
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setErrors([]);
    try {
      await action();
      await load();
      onChanged();
    } catch (err) {
      if (err instanceof TaskApiError) {
        if (err.isConflict) {
          setConflict(true);
          await load();
        } else {
          setErrors(err.isFixable ? err.missing : [err.message]);
        }
      } else {
        setErrors([err instanceof Error ? err.message : "Something went wrong"]);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!detail) {
    return <PageLoadingBoundary compact loading={!!(!detail)} skeleton={(
      <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 backdrop-blur-md">
        <BodySkeleton name="Task Details" kind="fields" labels={["Task","Status","Priority","Assignee","Due date","Description"]} rows={4} />
      </div>
    )}>{null}</PageLoadingBoundary>;
  }

  const { task, sections, readiness, allowed_transitions, can_delegate } = detail;
  const tabs = (Object.keys(TAB_META) as Tab[]).filter((name) => sections.includes(name));
  const activeTab = tabs.includes(tab) ? tab : tabs[0];
  const canReportBlocker =
    task.status !== "Blocked" && ["Not Started", "Work in Progress"].includes(task.status);

  return <PageLoadingBoundary compact loading={!!(!detail)} skeleton={(
      <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 backdrop-blur-md">
        <BodySkeleton name="Task Details" kind="fields" labels={["Task","Status","Priority","Assignee","Due date","Description"]} rows={4} />
      </div>
    )}>{(
    <>
      {/* Keyframes and the cursor spotlight, matching WorkOrderDetail. Defined
          inline here because that is how every work-order modal in this codebase
          ships its animations — each one carries its own <style> block. */}
      <style>{`
        @keyframes tt-aurora-rotate { to { transform: rotate(360deg); } }
        @keyframes tt-shimmer       { 0% { background-position: -200% 0; } 100% { background-position: 200% 0; } }
        @keyframes tt-orb-pulse     { 0%,100% { opacity: .35; transform: scale(1); } 50% { opacity: .55; transform: scale(1.08); } }
        @keyframes tt-edge-pulse    { 0%,100% { opacity: .5; filter: blur(0.5px); } 50% { opacity: 1; filter: blur(0px); } }
        @keyframes tt-chip-fall {
          0%   { opacity: 0; transform: translateY(-14px) rotate(-4deg) scale(0.9); }
          60%  { opacity: 1; transform: translateY(4px)   rotate(1.5deg) scale(1.02); }
          100% { opacity: 1; transform: translateY(0)     rotate(0)      scale(1); }
        }
        @keyframes tt-section-rise { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes tt-gradient-drift { 0%,100% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } }

        .tt-chip-anim    { animation: tt-chip-fall 520ms cubic-bezier(.34,1.56,.64,1) both; }
        .tt-section-anim { animation: tt-section-rise 500ms cubic-bezier(.2,.9,.3,1.1) both; }
        .tt-gradient-drift { background-size: 200% 200%; animation: tt-gradient-drift 8s ease-in-out infinite; }

        .tt-spotlight::before {
          content: "";
          position: absolute; inset: 0;
          border-radius: inherit;
          background: radial-gradient(500px circle at var(--tt-mx, 50%) var(--tt-my, 50%), rgba(52,211,153,0.10), rgba(139,92,246,0.06) 25%, transparent 45%);
          pointer-events: none;
          transition: background 120ms linear;
          z-index: 1;
        }

        .tt-section-head { position: relative; }
        .tt-section-head::after {
          content: ""; position: absolute; left: 0; bottom: -4px; height: 2px; width: 24px;
          background: linear-gradient(90deg, rgb(16,185,129), rgb(45,212,191), transparent);
          border-radius: 2px;
          transition: width 350ms cubic-bezier(.2,.9,.3,1.1);
        }
        .tt-section-head:hover::after { width: 60px; }

        @media (prefers-reduced-motion: reduce) {
          .tt-chip-anim, .tt-section-anim, .tt-gradient-drift { animation: none; }
        }
      `}</style>

      {/* Glass backdrop with vignette */}
      <div className="fixed inset-0 z-[120]" onClick={onClose}>
        <div className="absolute inset-0 bg-slate-900/25 backdrop-blur-md dark:bg-black/75" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_20%,rgba(15,23,42,0.18)_100%)] dark:bg-[radial-gradient(circle_at_center,transparent_20%,rgba(0,0,0,0.7)_100%)]" />
      </div>

      {/* Spatial shell with 3D entry */}
      <div
        className="pointer-events-none fixed inset-0 z-[121] flex items-center justify-center p-3 sm:p-4"
        style={{ perspective: "1400px" }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Task ${task.display_id}`}
          className="pointer-events-auto relative w-full max-w-5xl h-[calc(100vh-4rem)]
                     transition-all duration-500 ease-[cubic-bezier(.34,1.56,.64,1)]"
          style={{
            transformStyle: "preserve-3d",
            transform: mounted
              ? "rotateX(0deg) translateY(0) scale(1)"
              : "rotateX(18deg) translateY(60px) scale(0.94)",
            opacity: mounted ? 1 : 0,
            transformOrigin: "50% 100%",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Rotating aurora border */}
          <div aria-hidden className="pointer-events-none absolute -inset-[1px] overflow-hidden rounded-3xl opacity-70">
            <div
              className="absolute -inset-[100%]"
              style={{
                background:
                  "conic-gradient(from 0deg, transparent 0%, rgba(16,185,129,0.65) 12%, rgba(45,212,191,0.65) 22%, rgba(56,189,248,0.6) 34%, rgba(139,92,246,0.6) 48%, rgba(217,70,239,0.55) 58%, transparent 68%, transparent 100%)",
                animation: "tt-aurora-rotate 8s linear infinite",
              }}
            />
          </div>

          {/* Inner glass shell */}
          <div
            ref={shellRef}
            onMouseMove={handleMouseMove}
            className="tt-spotlight relative flex h-full flex-col overflow-hidden rounded-3xl border border-slate-200
                       bg-white shadow-[0_25px_80px_rgba(15,23,42,0.18)]
                       dark:border-white/10 dark:bg-gradient-to-br dark:from-[#050914] dark:via-[#0a0f1e] dark:to-[#040a12]
                       dark:backdrop-blur-2xl dark:shadow-[0_25px_80px_rgba(0,0,0,0.85)]"
          >
            {/* Corner light orbs */}
            <div className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full bg-emerald-500/25 blur-3xl" style={{ animation: "tt-orb-pulse 6s ease-in-out infinite" }} />
            <div className="pointer-events-none absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-violet-600/25 blur-3xl" style={{ animation: "tt-orb-pulse 6s ease-in-out infinite 3s" }} />
            <div className="pointer-events-none absolute top-1/2 -right-32 h-56 w-56 rounded-full bg-teal-500/20 blur-3xl" style={{ animation: "tt-orb-pulse 8s ease-in-out infinite 1.5s" }} />
            <div className="pointer-events-none absolute -bottom-16 -left-24 h-64 w-64 rounded-full bg-cyan-600/15 blur-3xl" style={{ animation: "tt-orb-pulse 7s ease-in-out infinite 2s" }} />

            {/* Edge highlights */}
            <div className="pointer-events-none absolute inset-x-0 top-0 h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(16,185,129,0.95), rgba(45,212,191,0.95), rgba(103,232,249,0.9), rgba(167,139,250,0.9), transparent)", backgroundSize: "200% 100%", animation: "tt-shimmer 4s linear infinite" }} />
            <div className="pointer-events-none absolute inset-y-0 left-0 w-px" style={{ background: "linear-gradient(180deg, transparent, rgba(16,185,129,0.75), rgba(45,212,191,0.6), transparent)", animation: "tt-edge-pulse 5s ease-in-out infinite" }} />
            <div className="pointer-events-none absolute inset-y-0 right-0 w-px" style={{ background: "linear-gradient(180deg, transparent, rgba(167,139,250,0.65), rgba(232,121,249,0.6), transparent)", animation: "tt-edge-pulse 5s ease-in-out infinite 2.5s" }} />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(45,212,191,0.8), rgba(103,232,249,0.75), rgba(16,185,129,0.75), transparent)", backgroundSize: "200% 100%", animation: "tt-shimmer 6s linear infinite reverse" }} />

          {/* ── Header ───────────────────────────────────────────── */}
          <PopupHeader review={{ kind: "task_tracker_details", label: "Task details" }} crumbs={task.display_id} kind={<span className="tm-pillbtn">Task</span>}
            title={<h2 className="tm-ttl">{task.title}</h2>}
            status={<><span
                    className={`tt-chip-anim inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]
                                font-semibold backdrop-blur-md transition-all duration-200 hover:scale-[1.04] ${STATUS_STYLE[task.status]}`}
                    style={{ animationDelay: "60ms" }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current shadow-[0_0_5px_currentColor]" />
                    {task.status}
                  </span>

                  <span
                    className={`tt-chip-anim inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]
                                font-semibold backdrop-blur-md transition-all duration-200 hover:scale-[1.04] ${PRIORITY_STYLE[cleanTaskPriorityText(task.priority)]}`}
                    style={{ animationDelay: "120ms" }}
                  >
                    {cleanTaskPriorityText(task.priority)}
                  </span></>} subtitle={<><div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span
                    className="tt-chip-anim rounded-full border border-slate-300 bg-white px-2 py-1 font-mono text-[10px]
                               text-slate-950 shadow-sm dark:border-slate-300/25 dark:bg-slate-500/25 dark:text-slate-100 dark:backdrop-blur-md"
                    style={{ animationDelay: "0ms" }}
                  >
                    {task.display_id}
                  </span>



                  <span
                    className="tt-chip-anim inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50
                               px-2.5 py-1 text-[11px] font-semibold text-violet-700 backdrop-blur-md transition-all duration-200
                               hover:scale-[1.04] hover:shadow-[0_0_20px_rgba(167,139,250,0.4)] hover:ring-2 hover:ring-violet-400/50
                               dark:border-violet-400/35 dark:bg-violet-500/25 dark:text-violet-100"
                    style={{ animationDelay: "180ms" }}
                  >
                    <User size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                    {task.assignee_name || "Unassigned"}
                  </span>

                  {task.due_date && (
                    <span
                      className={`tt-chip-anim inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px]
                                  font-semibold backdrop-blur-md transition-all duration-200 hover:scale-[1.04] ${
                                    task.is_overdue
                                      ? "border-rose-300 bg-gradient-to-br from-rose-500/35 via-pink-400/25 to-red-500/35 text-rose-700 hover:shadow-[0_0_22px_rgba(244,63,94,0.55)] hover:ring-2 hover:ring-rose-400/60 dark:border-rose-400/40 dark:text-rose-100"
                                      : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:shadow-[0_0_20px_rgba(52,211,153,0.4)] hover:ring-2 hover:ring-emerald-400/50 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-100"
                                  }`}
                      style={{ animationDelay: "240ms" }}
                    >
                      <Calendar size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                      {task.is_overdue ? `${task.days_overdue}d overdue` : formatDate(task.due_date)}
                    </span>
                  )}

                  {task.sop_version && (
                    <span
                      className="tt-chip-anim inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50
                                 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 backdrop-blur-md transition-all duration-200
                                 hover:scale-[1.04] hover:shadow-[0_0_22px_rgba(56,189,248,0.35)] hover:ring-2 hover:ring-sky-400/50
                                 dark:border-sky-400/30 dark:bg-sky-500/15 dark:text-sky-100"
                      style={{ animationDelay: "300ms" }}
                      title="The SOP version this run was executed against — frozen at run time"
                    >
                      <ShieldCheck size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                      SOP v{task.sop_version}
                    </span>
                  )}

                  {task.tag_store && (
                    <span
                      className="tt-chip-anim rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px]
                                 font-semibold uppercase tracking-wider text-slate-700 backdrop-blur-md
                                 dark:border-white/10 dark:bg-white/[0.06] dark:text-dark-text2"
                      style={{ animationDelay: "360ms" }}
                    >
                      {task.tag_store}
                    </span>
                  )}
                </div></>}
            actions={<><button
                onClick={onClose}
                className="shrink-0 rounded-lg border border-slate-300 bg-white p-1.5 text-slate-500 transition-all duration-200
                           hover:rotate-90 hover:scale-110 hover:border-rose-400/40 hover:bg-rose-50 hover:text-rose-700
                           hover:shadow-[0_0_20px_rgba(244,63,94,0.4)] active:scale-95
                           dark:border-white/10 dark:bg-white/5 dark:text-dark-text3 dark:hover:bg-rose-500/20 dark:hover:text-rose-200"
                aria-label="Close"
              >
                <X size={16} />
              </button></>} />

          {/* ── Action bar ───────────────────────────────────────── */}
          <div className="relative z-10 flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white/[0.02] px-5 py-2.5 dark:border-white/10">
            {allowed_transitions.length === 0 && !canReportBlocker && (
              <span className="text-[10px] text-dark-text3">
                No actions available to you while this task is {task.status}.
              </span>
            )}

            {allowed_transitions.map((status) => (
              <ActionButton
                key={status}
                status={status}
                busy={busy}
                onClick={(reason) => run(() => taskApi.setStatus(task.id, status, task.version, reason))}
              />
            ))}

            {task.status === "Needs Approval" && meta.my_role !== "employee" && (
              <button
                onClick={() => run(() => taskApi.approve(task.id, task.version))}
                disabled={busy}
                className="px-2.5 py-1 text-[10px] rounded bg-emerald-600 text-white hover:bg-emerald-500
                           disabled:opacity-50"
              >
                Approve
              </button>
            )}

            {task.status === "Blocked" && meta.my_role !== "employee" && (
              <UnblockButton busy={busy} onSubmit={(notes) => run(() => taskApi.unblock(task.id, notes, task.version))} />
            )}

            {canReportBlocker && (
              <button
                onClick={() => setBlockOpen(true)}
                disabled={busy}
                className="px-2.5 py-1 text-[10px] rounded border border-red-500/40 bg-red-500/10
                           text-red-300 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1"
              >
                <Ban className="w-3 h-3" />
                Report blocker
              </button>
            )}

            <div className="flex-1" />

            {readiness.ready ? (
              <span className="text-[10px] text-emerald-300 flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" />
                All proof requirements met
              </span>
            ) : (
              <span className="text-[10px] text-amber-300 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" />
                {readiness.blockers.length} requirement{readiness.blockers.length === 1 ? "" : "s"} outstanding
              </span>
            )}
          </div>

          {/* ── Messages ─────────────────────────────────────────── */}
          {conflict && (
            <div className="mx-4 mt-3 border border-amber-500/40 bg-amber-500/10 rounded p-2.5">
              <p className="text-[11px] text-amber-200">
                Someone else updated this task while you had it open. The latest version is shown —
                check it before trying again.
              </p>
            </div>
          )}
          {errors.length > 0 && (
            <div className="mx-4 mt-3 border border-red-500/40 bg-red-500/10 rounded p-2.5">
              <p className="text-[11px] text-red-300 font-medium mb-1 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors.length === 1 ? "Cannot do that yet" : `${errors.length} things still needed`}
              </p>
              <ul className="list-disc list-inside space-y-0.5">
                {errors.map((message) => (
                  <li key={message} className="text-[10px] text-red-200">{message}</li>
                ))}
              </ul>
            </div>
          )}

          {/* ── Tabs ─────────────────────────────────────────────── */}
          <nav className="relative z-10 flex gap-1 border-b border-slate-200 px-5 pt-3 dark:border-white/10">
            {tabs.map((name) => {
              const Icon = TAB_META[name].icon;
              const count =
                name === "checklist"
                  ? detail.checklist?.length
                  : name === "evidence"
                    ? detail.evidence?.length
                    : name === "escalation"
                      ? detail.escalations?.length
                      : undefined;
              return (
                <button
                  key={name}
                  onClick={() => setTab(name)}
                  className={`px-2.5 py-1.5 text-[10px] rounded-t border-b-2 flex items-center gap-1 ${
                    activeTab === name
                      ? "border-dark-accent text-dark-text"
                      : "border-transparent text-dark-text3 hover:text-dark-text2"
                  }`}
                >
                  <ProductTabIcon label={TAB_META[name].label} icon={<Icon className="w-3 h-3" />} />
                  {TAB_META[name].label}
                  {count !== undefined && count > 0 && (
                    <span className="text-[9px] text-dark-text3 tabular-nums">({count})</span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* ── Body ─────────────────────────────────────────────── */}
          <div className="custom-scrollbar relative z-10 flex-1 overflow-y-auto p-5">
            {activeTab === "overview" && (
              <OverviewSection detail={detail} meta={meta} users={users} canDelegate={can_delegate} run={run} busy={busy} />
            )}
            {activeTab === "checklist" && (
              <ChecklistSection detail={detail} run={run} busy={busy} />
            )}
            {activeTab === "evidence" && <EvidenceSection detail={detail} run={run} busy={busy} />}
            {activeTab === "escalation" && <EscalationSection detail={detail} />}
            {activeTab === "history" && <HistorySection detail={detail} />}
          </div>
          </div>
        </div>
      </div>

      {blockOpen && (
        <BlockTaskModal
          task={task}
          users={users}
          defaultOwnerId={task.escalation_owner_id}
          onClose={() => setBlockOpen(false)}
          onBlocked={async () => {
            setBlockOpen(false);
            await load();
            onChanged();
          }}
        />
      )}
    </>
  )}</PageLoadingBoundary>;
}

/* ── Action button, prompting for a reason where the server demands one ──── */

function ActionButton({
  status,
  busy,
  onClick,
}: {
  status: TaskStatus;
  busy: boolean;
  onClick: (reason?: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");

  /* Reopening finished work is the one move the server refuses without a
     written reason, so it is the one move that asks for one up front. */
  const needsReason = status === "Work in Progress";

  if (asking) {
    return (
      <span className="flex items-center gap-1">
        <input
          autoFocus
          className={`${FIELD} w-56`}
          placeholder="Why is this going back?"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && reason.trim()) {
              onClick(reason.trim());
              setAsking(false);
              setReason("");
            }
            if (e.key === "Escape") setAsking(false);
          }}
        />
        <button
          onClick={() => {
            onClick(reason.trim() || undefined);
            setAsking(false);
            setReason("");
          }}
          className="px-2 py-1 text-[10px] rounded bg-dark-accent text-white"
        >
          Go
        </button>
      </span>
    );
  }

  return (
    <button
      onClick={() => (needsReason ? setAsking(true) : onClick())}
      disabled={busy}
      className="px-2.5 py-1 text-[10px] rounded border border-dark-border bg-dark-bg3 text-dark-text2
                 hover:text-dark-text hover:border-dark-accent disabled:opacity-50"
    >
      Move to {status}
    </button>
  );
}

function UnblockButton({ busy, onSubmit }: { busy: boolean; onSubmit: (notes: string) => void }) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        disabled={busy}
        className="px-2.5 py-1 text-[10px] rounded bg-dark-accent text-white hover:opacity-90 disabled:opacity-50"
      >
        Resolve blocker
      </button>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <input
        autoFocus
        className={`${FIELD} w-64`}
        placeholder="How was it resolved?"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && notes.trim().length >= 3) {
            onSubmit(notes.trim());
            setOpen(false);
          }
          if (e.key === "Escape") setOpen(false);
        }}
      />
      <button
        onClick={() => {
          if (notes.trim().length >= 3) {
            onSubmit(notes.trim());
            setOpen(false);
          }
        }}
        className="px-2 py-1 text-[10px] rounded bg-dark-accent text-white"
      >
        Resolve
      </button>
    </span>
  );
}

/* ── Sections ────────────────────────────────────────────────────────────── */

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5 border-b border-dark-border/40">
      <span className="text-[10px] uppercase tracking-wider text-dark-text3 w-32 shrink-0 pt-0.5">
        {label}
      </span>
      <span className="text-[11px] text-dark-text2 min-w-0">{children}</span>
    </div>
  );
}

function OverviewSection({
  detail,
  meta,
  users,
  canDelegate,
  run,
  busy,
}: {
  detail: TaskDetail;
  meta: FilterMeta;
  users: DirectoryUser[];
  canDelegate: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
}) {
  const { task } = detail;
  const [notes, setNotes] = useState(task.employee_notes || "");
  const isEmployee = meta.my_role === "employee";

  return (
    <div className="flex flex-col gap-4">
      {task.description && (
        <p className="text-[11px] text-dark-text2 leading-relaxed whitespace-pre-wrap">
          {task.description}
        </p>
      )}

      {!detail.readiness.ready && (
        <div className="border border-amber-500/30 bg-amber-500/[0.06] rounded p-2.5">
          <p className="text-[10px] uppercase tracking-wider text-amber-300 mb-1">
            Before this can be submitted
          </p>
          <ul className="list-disc list-inside space-y-0.5">
            {detail.readiness.blockers.map((item) => (
              <li key={item} className="text-[10px] text-dark-text2">{item}</li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <Row label="Assignee">
          {canDelegate ? (
            <select
              className={`${FIELD} max-w-xs`}
              value={task.assignee_id ?? ""}
              disabled={busy}
              onChange={(e) =>
                run(() =>
                  taskApi.assign(task.id, {
                    assignee_id: Number(e.target.value),
                    version: task.version,
                  }),
                )
              }
            >
              <option value="">Unassigned</option>
              {users.map((user) => (
                <option key={user.id} value={user.id}>{user.name}</option>
              ))}
            </select>
          ) : (
            task.assignee_name || "Unassigned"
          )}
        </Row>
        <Row label="Due date">
          <span className={task.is_overdue ? "text-red-300" : ""}>{formatDate(task.due_date)}</span>
        </Row>
        <Row label="Department">{task.department_name || "—"}</Row>
        <Row label="Escalation owner">{task.escalation_owner_name || "Not set"}</Row>
        <Row label="Tags">
          <span className="flex flex-wrap gap-1">
            {[
              ["Store", task.tag_store],
              ["Process", task.tag_process],
              ["System", task.tag_system],
              ["Channel", task.tag_channel],
              ["Role", task.tag_role],
            ]
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <span
                  key={label as string}
                  className="px-1.5 py-0.5 text-[9px] rounded border border-dark-border bg-dark-bg3 text-dark-text3"
                >
                  {label}: {value}
                </span>
              ))}
            {!task.tag_store && !task.tag_process && !task.tag_system && "—"}
          </span>
        </Row>

        {/* §13 — data provenance is shown, not assumed */}
        <Row label="Data source">
          <span className="flex items-center gap-2 flex-wrap">
            <span className={`px-1.5 py-0.5 text-[9px] rounded border ${SYNC_STYLE[task.sync_status]}`}>
              {task.sync_status}
            </span>
            {task.source_system && (
              <span className="text-[10px] text-dark-text3">
                {task.source_system}
                {task.source_record_id ? ` · ${task.source_record_id}` : ""}
              </span>
            )}
            {task.last_sync_time && (
              <span className="text-[10px] text-dark-text3">
                last sync {formatDateTime(task.last_sync_time)}
              </span>
            )}
          </span>
        </Row>
        {task.validation_message && (
          <Row label="Validation">
            <span className="text-amber-300">{task.validation_message}</span>
          </Row>
        )}
        <Row label="Created">
          {formatDateTime(task.created_at)} by {task.created_by_name || "—"}
        </Row>
        {task.approved_at && (
          <Row label="Approved">{formatDateTime(task.approved_at)}</Row>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-wider text-dark-text3">
          {isEmployee ? "Your notes" : "Employee notes"}
        </span>
        <textarea
          className={`${FIELD} h-20 resize-none`}
          placeholder="What you did, and anything the next person needs to know."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <button
          onClick={() =>
            run(() => taskApi.patch(task.id, { employee_notes: notes, version: task.version }))
          }
          disabled={busy || notes === (task.employee_notes || "")}
          className="self-start px-2.5 py-1 text-[10px] rounded border border-dark-border bg-dark-bg3
                     text-dark-text2 hover:text-dark-text disabled:opacity-40"
        >
          Save notes
        </button>
      </div>

      {task.manager_notes !== undefined && (
        <div className="flex flex-col gap-1">
          <span className="text-[10px] uppercase tracking-wider text-dark-text3">Manager notes</span>
          <p className="text-[11px] text-dark-text2 bg-dark-bg3 border border-dark-border rounded p-2 whitespace-pre-wrap">
            {task.manager_notes || "—"}
          </p>
        </div>
      )}
    </div>
  );
}

function ChecklistSection({
  detail,
  run,
  busy,
}: {
  detail: TaskDetail;
  run: (action: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
}) {
  const items = detail.checklist || [];
  const evidence = detail.evidence || [];
  const [pickingFor, setPickingFor] = useState<number | null>(null);

  if (items.length === 0) {
    return <p className="text-[11px] text-dark-text3">This task has no checklist.</p>;
  }

  const done = items.filter((item) => item.is_completed).length;
  const mandatoryLeft = items.filter((item) => item.is_mandatory && !item.is_completed).length;

  const toggle = (item: ChecklistItem, evidenceId?: number) =>
    run(() => taskApi.toggleChecklist(detail.task.id, item.id, !item.is_completed, evidenceId));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <div className="flex-1 h-1 rounded bg-dark-bg3 overflow-hidden">
          <div
            className="h-full bg-dark-accent transition-all"
            style={{ width: `${(done / items.length) * 100}%` }}
          />
        </div>
        <span className="text-[10px] text-dark-text3 tabular-nums">
          {done}/{items.length} done
          {mandatoryLeft > 0 && ` · ${mandatoryLeft} mandatory left`}
        </span>
      </div>

      <ul className="flex flex-col gap-1">
        {items.map((item) => {
          const linked = evidence.find((e) => e.id === item.evidence_id);
          return (
            <li key={item.id} className="border border-dark-border rounded bg-dark-bg3">
              <div className="flex items-start gap-2 p-2">
                <button
                  onClick={() => {
                    /* An item that demands proof cannot be ticked bare — the
                       server refuses it, so ask which proof first. */
                    if (!item.is_completed && item.requires_proof && !item.evidence_id) {
                      setPickingFor(pickingFor === item.id ? null : item.id);
                    } else {
                      toggle(item);
                    }
                  }}
                  disabled={busy}
                  className="mt-0.5 shrink-0 disabled:opacity-40"
                  aria-label={item.is_completed ? `Un-tick ${item.label}` : `Tick ${item.label}`}
                >
                  {item.is_completed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Circle className="w-4 h-4 text-dark-text3" />
                  )}
                </button>

                <div className="min-w-0 flex-1">
                  <p
                    className={`text-[11px] ${
                      item.is_completed ? "text-dark-text3 line-through" : "text-dark-text"
                    }`}
                  >
                    {item.label}
                  </p>
                  <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                    {item.is_mandatory ? (
                      <span className="text-[9px] text-amber-300">Mandatory</span>
                    ) : (
                      <span className="text-[9px] text-dark-text3">Optional</span>
                    )}
                    {item.requires_proof && (
                      <span className="text-[9px] text-dark-text3 flex items-center gap-0.5">
                        <Paperclip className="w-2.5 h-2.5" />
                        proof required
                      </span>
                    )}
                    {linked && (
                      <span className="text-[9px] text-emerald-300 truncate">
                        {linked.filename || linked.external_url}
                      </span>
                    )}
                    {item.completed_at && (
                      <span className="text-[9px] text-dark-text3">
                        {formatDateTime(item.completed_at)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {pickingFor === item.id && (
                <div className="border-t border-dark-border p-2">
                  {evidence.length === 0 ? (
                    <p className="text-[10px] text-amber-300">
                      No proof attached yet — add it on the Evidence tab first.
                    </p>
                  ) : (
                    <>
                      <p className="text-[10px] text-dark-text3 mb-1">Which proof covers this?</p>
                      <div className="flex flex-col gap-1">
                        {evidence.map((item2) => (
                          <button
                            key={item2.id}
                            onClick={() => {
                              toggle(item, item2.id);
                              setPickingFor(null);
                            }}
                            className="text-left px-2 py-1 rounded border border-dark-border
                                       hover:border-dark-accent text-[10px] text-dark-text2 truncate"
                          >
                            {EVIDENCE_LABEL[item2.kind]} — {item2.filename || item2.external_url}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EvidenceSection({
  detail,
  run,
  busy,
}: {
  detail: TaskDetail;
  run: (action: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
}) {
  const evidence = detail.evidence || [];
  const [kind, setKind] = useState<EvidenceKind>("shopify");
  const [url, setUrl] = useState("");
  const [uploading, setUploading] = useState(false);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1.5 flex-wrap">
        <select
          className={`${FIELD} w-36`}
          value={kind}
          onChange={(e) => setKind(e.target.value as EvidenceKind)}
        >
          {(Object.keys(EVIDENCE_LABEL) as EvidenceKind[]).map((option) => (
            <option key={option} value={option}>{EVIDENCE_LABEL[option]}</option>
          ))}
        </select>
        <input
          className={`${FIELD} flex-1 min-w-[240px]`}
          placeholder="Paste the link that proves the work"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button
          onClick={() =>
            run(async () => {
              await taskApi.addEvidenceLink(detail.task.id, { kind, url: url.trim() });
              setUrl("");
            })
          }
          disabled={busy || !url.trim()}
          className="px-2.5 py-1.5 text-[10px] rounded border border-dark-border bg-dark-bg3
                     text-dark-text2 hover:text-dark-text disabled:opacity-40 flex items-center gap-1"
        >
          <Link2 className="w-3 h-3" />
          Attach link
        </button>
        <label
          className="px-2.5 py-1.5 text-[10px] rounded border border-dashed border-dark-border
                     text-dark-text3 hover:border-dark-accent hover:text-dark-text cursor-pointer
                     flex items-center gap-1"
        >
          {<Upload className="w-3 h-3" />}
          Upload file
          <input
            type="file"
            className="hidden"
            accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,application/pdf"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setUploading(true);
              const guessed = file.type.startsWith("video/")
                ? "video"
                : file.type.startsWith("image/")
                  ? "screenshot"
                  : "document";
              await run(() => taskApi.uploadEvidence(detail.task.id, file, guessed as any));
              setUploading(false);
            }}
          />
        </label>
      </div>

      {evidence.length === 0 ? (
        <p className="text-[11px] text-dark-text3">
          No proof attached yet. Completion needs it, so add it as you go rather than at the end.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {evidence.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-2 border border-dark-border rounded bg-dark-bg3 p-2"
            >
              <span
                className={`px-1.5 py-0.5 text-[9px] rounded border shrink-0 ${
                  item.context === "blocked"
                    ? "border-red-500/30 bg-red-500/10 text-red-300"
                    : "border-dark-border bg-dark-bg2 text-dark-text3"
                }`}
              >
                {item.context === "blocked" ? "blocker" : EVIDENCE_LABEL[item.kind]}
              </span>
              <div className="min-w-0 flex-1">
                <a
                  href={item.external_url || item.file_path || "#"}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="text-[10px] text-dark-accent hover:underline truncate flex items-center gap-1"
                >
                  {item.filename || item.external_url}
                  <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                </a>
                <p className="text-[9px] text-dark-text3">
                  {item.uploaded_by_name || "—"} · {formatDateTime(item.uploaded_at)}
                  {item.caption ? ` · ${item.caption}` : ""}
                </p>
              </div>
              <button
                onClick={() => run(() => taskApi.deleteEvidence(detail.task.id, item.id))}
                disabled={busy}
                className="text-dark-text3 hover:text-red-400 disabled:opacity-40 shrink-0"
                aria-label="Remove proof"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EscalationSection({ detail }: { detail: TaskDetail }) {
  const escalations = detail.escalations || [];
  if (escalations.length === 0) {
    return <p className="text-[11px] text-dark-text3">This task has never been blocked.</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {escalations.map((item) => (
        <li
          key={item.id}
          className={`border rounded p-2.5 ${
            item.resolution_status === "Open"
              ? "border-red-500/40 bg-red-500/[0.06]"
              : "border-dark-border bg-dark-bg3"
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[11px] text-dark-text font-medium">{item.blocked_reason}</span>
            <span
              className={`px-1.5 py-0.5 text-[9px] rounded border shrink-0 ${
                item.resolution_status === "Open"
                  ? "border-red-500/40 bg-red-500/10 text-red-300"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              }`}
            >
              {item.resolution_status}
            </span>
          </div>
          <p className="text-[10px] text-dark-text2 whitespace-pre-wrap">{item.detailed_description}</p>
          <div className="mt-1.5 flex flex-col gap-0.5">
            <span className="text-[9px] text-dark-text3">
              Blocked by {item.blocked_by_name || "—"} on {formatDateTime(item.blocked_at)}
            </span>
            <span className="text-[9px] text-dark-text3">
              Escalated to {item.escalation_owner_name || "—"}
            </span>
            {item.resolved_at && (
              <span className="text-[9px] text-emerald-300">
                Resolved by {item.resolved_by_name || "—"} on {formatDateTime(item.resolved_at)}
                {item.resolution_notes ? ` — ${item.resolution_notes}` : ""}
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function HistorySection({ detail }: { detail: TaskDetail }) {
  const history = detail.history || [];
  if (history.length === 0) {
    return <p className="text-[11px] text-dark-text3">Nothing recorded yet.</p>;
  }
  return (
    <ol className="flex flex-col">
      {history.map((entry) => (
        <li key={entry.id} className="flex gap-2 py-1.5 border-b border-dark-border/40">
          <span className="text-[9px] text-dark-text3 tabular-nums w-28 shrink-0 pt-0.5">
            {formatDateTime(entry.created_at)}
          </span>
          <div className="min-w-0">
            <p className="text-[11px] text-dark-text2">{describeAction(entry)}</p>
            {entry.reason && (
              <p className="text-[9px] text-dark-text3 italic">“{entry.reason}”</p>
            )}
          </div>
          {entry.user_role && (
            <span className="ml-auto text-[9px] text-dark-text3 shrink-0">{entry.user_role}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
