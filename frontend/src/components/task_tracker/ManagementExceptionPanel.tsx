/**
 * Management Exception Panel (doc §14, §15).
 *
 * The backend pre-computes six exception queues (§14) plus team workload (§15)
 * in `management_metrics_service` — this panel is a read-only rendering of that
 * server-side judgement, never a client-side re-computation. The red-alert
 * widgets on top are the "management dashboard" summary; the grid below is the
 * §15 workload heatmap (colour = load_score vs the same overload thresholds the
 * backend used).
 */
import { useState } from "react";
import {
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronRight,
  Clock,
  Inbox,
  RefreshCw,
  ShieldAlert,
  Timer,
  XCircle,
} from "lucide-react";
import type { ExceptionTask, ExceptionsResponse, WorkloadRow } from "../../store/taskTrackerApi";
import { PRIORITY_STYLE, STATUS_STYLE } from "../../store/taskTrackerApi";
import { cleanTaskPriorityText } from "../../lib/taskTrackerText";
import { PageLoadError } from "../ui/PageLoader";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";

interface Props {
  data: ExceptionsResponse | null;
  loading: boolean;
  error?: string;
  onOpenTask: (id: number) => void;
  onRefresh: () => void;
  /**
   * §13 — provenance for the workload figures. The workload endpoint reports
   * whether it answered live or from `employee_workload_cache`, and when the
   * numbers were computed. Showing both means management is never looking at a
   * count without knowing how old it is; a stale cache can be spotted rather
   * than trusted.
   */
  workloadSource?: "live" | "cache" | null;
  workloadComputedAt?: string | null;
}

/* The company's chip: rounded-full, backdrop-blurred, one line, and it lifts
   into a ring and a glow on hover. Copied from the work-order detail header
   rather than reinvented as a stat card — eight cards read as a wall, eight
   chips read as a sentence. */
const CHIP_BASE =
  "mx-chip inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold " +
  "backdrop-blur-md transition-all duration-200 hover:scale-[1.04] active:scale-95";

/* `bucket` is the queue a tile drills into. Ageing blockers live inside the
   blocked queue, and overloaded staff are read off the workload grid rather
   than a task list, so that tile only expands the panel. */
const WIDGETS = [
  { key: "overdue", label: "Overdue", icon: Clock, tone: "red", bucket: "overdue" },
  { key: "blocked", label: "Blocked", icon: Ban, tone: "red", bucket: "blocked" },
  { key: "ageing_blockers", label: "Ageing blockers", icon: ShieldAlert, tone: "red", bucket: "blocked" },
  { key: "awaiting_approval", label: "Awaiting approval", icon: Timer, tone: "amber", bucket: "awaiting_approval" },
  { key: "stalled", label: "Stalled", icon: AlertTriangle, tone: "amber", bucket: "stalled" },
  { key: "failed", label: "Failed", icon: XCircle, tone: "amber", bucket: "failed" },
  { key: "unassigned", label: "Unassigned", icon: Inbox, tone: "amber", bucket: "unassigned" },
  { key: "overloaded_employees", label: "Overloaded", icon: AlertTriangle, tone: "red", bucket: null },
] as const;

/* Written out in full rather than interpolated — Tailwind only ships classes it
   can find as literal strings, so a `border-${tone}-500/40` never renders. */
const TONE: Record<string, { chip: string; count: string }> = {
  red: {
    chip: "border-rose-400/35 bg-rose-500/15 text-rose-100 hover:ring-2 hover:ring-rose-400/50 hover:shadow-[0_0_20px_rgba(244,63,94,0.4)]",
    count: "bg-rose-500/30 text-rose-50",
  },
  amber: {
    chip: "border-amber-400/35 bg-amber-500/15 text-amber-100 hover:ring-2 hover:ring-amber-400/50 hover:shadow-[0_0_20px_rgba(251,191,36,0.35)]",
    count: "bg-amber-500/30 text-amber-50",
  },
  /* Nothing wrong here — the chip keeps its place so the row does not reshuffle
     day to day, but it recedes instead of shouting. */
  quiet: {
    chip: "border-white/10 bg-white/[0.04] text-dark-text3 hover:border-white/25 hover:text-dark-text2",
    count: "bg-white/[0.06] text-dark-text3",
  },
};

const BUCKETS: { key: keyof ExceptionsResponse; label: string }[] = [
  { key: "overdue", label: "Overdue" },
  { key: "blocked", label: "Blocked" },
  { key: "awaiting_approval", label: "Awaiting approval" },
  { key: "stalled", label: "Stalled" },
  { key: "failed", label: "Failed" },
  { key: "unassigned", label: "Unassigned" },
];

/** §15 load colour — mirrors the backend's overload rule so the grid and the
 *  threshold warning never disagree. */
function heatColor(row: WorkloadRow): string {
  if (row.is_overloaded)
    return "border-rose-500/40 bg-gradient-to-br from-rose-500/[0.18] via-rose-500/[0.06] to-transparent text-rose-100 hover:border-rose-400/70";
  if (row.overdue_tasks > 0)
    return "border-amber-500/35 bg-gradient-to-br from-amber-500/[0.16] via-amber-500/[0.05] to-transparent text-amber-100 hover:border-amber-400/60";
  return "border-emerald-500/25 bg-gradient-to-br from-emerald-500/[0.12] via-emerald-500/[0.04] to-transparent text-emerald-100 hover:border-emerald-400/50";
}

/** Avatar tint for the heatmap, mirroring the load colour. */
function heatAvatar(row: WorkloadRow): string {
  if (row.is_overloaded) return "border-rose-400/40 bg-rose-500/25 text-rose-100";
  if (row.overdue_tasks > 0) return "border-amber-400/40 bg-amber-500/25 text-amber-100";
  return "border-emerald-400/40 bg-emerald-500/25 text-emerald-100";
}

export default function ManagementExceptionPanel({
  data,
  loading,
  error,
  onOpenTask,
  onRefresh,
  workloadSource,
  workloadComputedAt,
}: Props) {
  const [open, setOpen] = useState<keyof ExceptionsResponse>("overdue");
  /* Collapsed by default. Expanded, the six queues plus the workload grid are
     tall enough to push the task table off the first screen — and the tile row
     alone already answers "does anything need me right now?". Drilling in is a
     deliberate second step. */
  const [expanded, setExpanded] = useState(false);

  const summary = data?.summary;
  const workload = data?.workload || [];
  /* Nothing on fire: say so in one line rather than showing eight zeros. */
  const totalFlagged = summary
    ? WIDGETS.reduce((sum, widget) => sum + (summary[widget.key] ?? 0), 0)
    : 0;

  const initialLoading = !data && (loading || !error);
  const renderContent = () => {
    if (!data && (loading || !error)) return null;
    if (!data || !summary) return <PageLoadError name="management exceptions" message={error || "The exception summary was unavailable. Please try again."} onRetry={onRefresh} retrying={loading} className="!min-h-28 !h-auto" />;
  
    return (
      <div className="border-b border-dark-border bg-dark-bg2 px-3 py-2 flex flex-col gap-2">
        {/* The chip drop, matching the work-order header's entrance. Every modal
            in this codebase ships its own keyframes, so this panel does too. */}
        <style>{`
          @keyframes mx-chip-fall {
            0%   { opacity: 0; transform: translateY(-10px) rotate(-3deg) scale(0.92); }
            60%  { opacity: 1; transform: translateY(3px)   rotate(1deg)  scale(1.02); }
            100% { opacity: 1; transform: translateY(0)     rotate(0)     scale(1); }
          }
          .mx-chip { animation: mx-chip-fall 460ms cubic-bezier(.34,1.56,.64,1) both; }
          @media (prefers-reduced-motion: reduce) { .mx-chip { animation: none; } }
        `}</style>
  
        {/* ── Header ─────────────────────────────────────────────── */}
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[10px] uppercase tracking-wider text-dark-text3 flex items-center gap-1.5 flex-wrap min-w-0">
            <button
              onClick={() => setExpanded((current) => !current)}
              className="flex items-center gap-1.5 hover:text-dark-text uppercase tracking-wider"
              aria-expanded={expanded}
              title={expanded ? "Collapse the queues" : "Expand the queues and workload grid"}
            >
              {expanded ? (
                <ChevronDown className="w-3 h-3 text-dark-text3" />
              ) : (
                <ChevronRight className="w-3 h-3 text-dark-text3" />
              )}
              <ShieldAlert className="w-3.5 h-3.5 text-red-400" />
              Management exceptions
            </button>
            <span className="normal-case tracking-normal text-dark-text3">
              generated {data.generated_at ? new Date(data.generated_at).toLocaleTimeString() : ""}
            </span>
            {workloadSource && (
              <span
                className={`px-1.5 py-0.5 rounded border normal-case tracking-normal ${
                  workloadSource === "live"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                }`}
                title={
                  workloadSource === "live"
                    ? "Workload counted from task rows just now"
                    : "Workload served from employee_workload_cache"
                }
              >
                workload: {workloadSource}
                {workloadComputedAt
                  ? ` · ${new Date(workloadComputedAt).toLocaleTimeString()}`
                  : ""}
              </span>
            )}
          </h3>
          <button
            onClick={onRefresh}
            className="text-dark-text3 hover:text-dark-text p-1"
            aria-label="Refresh exceptions"
            title="Reload exceptions & workload"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
  
        {/* ── Red-alert tiles ────────────────────────────────────── */}
        {totalFlagged === 0 ? (
          <p className="text-[10px] text-emerald-300">
            Nothing needs attention — no overdue, blocked or unassigned work, and nobody overloaded.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {WIDGETS.map((widget, index) => {
              const count = summary[widget.key] ?? 0;
              const Icon = widget.icon;
              const tone = TONE[count === 0 ? "quiet" : widget.tone];
              return (
                <button
                  key={widget.key}
                  onClick={() => {
                    setExpanded(true);
                    if (widget.bucket) setOpen(widget.bucket as keyof ExceptionsResponse);
                  }}
                  title={
                    widget.bucket
                      ? `Show the ${widget.label.toLowerCase()} queue`
                      : "Show the workload grid"
                  }
                  className={`${CHIP_BASE} ${tone.chip}`}
                  style={{ animationDelay: `${index * 45}ms` }}
                >
                  <Icon size={11} className="drop-shadow-[0_0_4px_currentColor]" />
                  <span>{widget.label}</span>
                  <span className={`rounded-full px-1.5 text-[10px] font-bold tabular-nums ${tone.count}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
  
        {/* ── Exception queues + §15 heatmap ─────────────────────── */}
        <div
          className={`${expanded ? "grid" : "hidden"} grid-cols-1 lg:grid-cols-3 gap-2.5`}
        >
          {/* Left — the six §14 buckets, one expanded at a time */}
          <div className="lg:col-span-2 flex flex-col gap-1 min-w-0">
            {BUCKETS.map((bucket) => {
              const rows = (data[bucket.key] || []) as ExceptionTask[];
              const active = open === bucket.key;
              return (
                <div
                  key={bucket.key}
                  className="border border-dark-border rounded bg-dark-bg3 overflow-hidden"
                >
                  <button
                    onClick={() => setOpen(active ? "overdue" : bucket.key)}
                    className="w-full flex items-center gap-1.5 px-2 py-1.5 text-left hover:bg-dark-bg2/60"
                  >
                    {active ? (
                      <ChevronDown className="w-3 h-3 text-dark-text3" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-dark-text3" />
                    )}
                    <span className="text-[10px] font-medium text-dark-text">{bucket.label}</span>
                    <span className="text-[9px] text-dark-text3 tabular-nums">({rows.length})</span>
                    {rows.some((r) => r.is_ageing) && (
                      <span className="text-[9px] text-red-300">ageing</span>
                    )}
                  </button>
  
                  {active && (
                    <ul className="border-t border-dark-border">
                      {rows.length === 0 ? (
                        <li className="px-2 py-2 text-[10px] text-dark-text3">Nothing here.</li>
                      ) : (
                        rows.slice(0, 6).map((row) => (
                          <li
                            key={row.id}
                            onClick={() => onOpenTask(row.id)}
                            className="px-2 py-1.5 flex items-center gap-2 hover:bg-dark-bg2 cursor-pointer border-b border-dark-border/40 last:border-0"
                          >
                            <span className="text-[9px] font-mono text-dark-text3 shrink-0">
                              {row.display_id}
                            </span>
                            <span className="text-[10px] text-dark-text truncate flex-1">{row.title}</span>
                            {row.is_overdue && (
                              <span className="text-[9px] text-red-300 shrink-0">
                                {row.days_overdue}d overdue
                              </span>
                            )}
                            {row.is_ageing && (
                              <span className="text-[9px] text-red-300 shrink-0">
                                {row.days_blocked}d blocked
                              </span>
                            )}
                            <span className={`px-1.5 py-0.5 text-[8px] rounded border shrink-0 ${STATUS_STYLE[row.status]}`}>
                              {row.status}
                            </span>
                            <span className={`px-1 py-0.5 text-[8px] rounded border shrink-0 ${PRIORITY_STYLE[cleanTaskPriorityText(row.priority)]}`}>
                              {cleanTaskPriorityText(row.priority)}
                            </span>
                            <span className="text-[9px] text-dark-text3 shrink-0">
                              {row.assignee_name || "Unassigned"}
                            </span>
                          </li>
                        ))
                      )}
                      {rows.length > 6 && (
                        <li className="px-2 py-1 text-[9px] text-dark-text3">
                          +{rows.length - 6} more — open the filter toolbar to browse all
                        </li>
                      )}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
  
          {/* Right — §15 workload heatmap */}
          <div className="flex flex-col gap-1 min-w-0">
            <span className="text-[10px] uppercase tracking-wider text-dark-text3">Team workload</span>
  
            {workload.length === 0 ? (
              <p className="text-[10px] text-dark-text3">No workload data.</p>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {workload.map((row) => (
                  <div
                    key={row.user_id}
                    className={`flex flex-col gap-1 rounded-xl border px-2 py-2 backdrop-blur-md transition-all duration-200 ${heatColor(row)}`}
                    title={`${row.user_name}: ${row.active_tasks} active, ${row.overdue_tasks} overdue, ${row.blocked_tasks} blocked, ${row.pending_approval} pending — load ${row.load_score}`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[9px] font-black ${heatAvatar(row)}`}
                      >
                        {(row.user_name || "—").charAt(0).toUpperCase()}
                      </span>
                      <span className="truncate text-[10px] font-semibold">{row.user_name}</span>
                    </div>
  
                    {/* Load bar — the score against the point the backend calls overloaded */}
                    <div className="h-1 overflow-hidden rounded-full bg-black/30">
                      <div
                        className="h-full rounded-full bg-current opacity-70 shadow-[0_0_6px_currentColor] transition-all"
                        style={{ width: `${Math.min(100, Math.round((row.load_score / 15) * 100))}%` }}
                      />
                    </div>
  
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[8.5px] tabular-nums opacity-80">
                        {row.active_tasks} act · {row.overdue_tasks} od · {row.blocked_tasks} blk
                      </span>
                      <span className="shrink-0 text-[9px] font-bold tabular-nums">
                        {row.is_overloaded ? "OVER" : row.load_score}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {workload.some((r) => r.assignee_inactive) && (
              <p className="text-[9px] text-amber-300">
                Some employees are deactivated — their tasks appear in the orphaned assignees report.
              </p>
            )}
  
            <div className="flex flex-col gap-1 text-[9px] text-dark-text3 border-t border-dark-border pt-1.5">
              <span>Legend:</span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500/20 border border-emerald-500/40 inline-block" />
                healthy
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500/15 border border-amber-500/40 inline-block" />
                has overdue
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-red-500/20 border border-red-500/50 inline-block" />
                overloaded (act &gt; {data.thresholds?.overload_active} or od &gt; {data.thresholds?.overload_overdue})
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <PageLoadingBoundary className="!h-auto !flex-none" name="management exceptions" skeletonKey="task_tracker:management_exceptions" contentOnly loading={initialLoading} error={!initialLoading && (!data || !summary)}>
      {renderContent()}
    </PageLoadingBoundary>
  );
}
