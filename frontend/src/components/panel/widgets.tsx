import ColorableTable from "../table/ColorableTable";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Area, AreaChart, Bar, BarChart, Cell, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  Activity, AlertTriangle, ArrowUpRight, CalendarClock, Camera, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Clock, Crop, Crosshair,
  CalendarDays, ExternalLink, Eye, EyeOff, Filter, Flame, Gauge, Globe2, Inbox, Instagram, ListChecks,  Mail, MessageCircle, MessageSquare, Palette, Phone, Plus, Repeat, Rocket, RotateCcw, Ruler, Search, Sparkles, Store, Table2, Trash2, User, Wand2, X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { CustomDateRangePicker } from "../ui/CustomDateRangePicker";
import {
  PRIORITY_LEVELS, STATUS_LEVELS, STATUS_CONFIG, PRIORITY_CONFIG, getEffectiveProgress, getEffectiveStatus, getPriority,
  COMPLETION_PENDING_STATUS, COMPLETION_REJECTED_STATUS,
  type PipelineItem, type PriorityLevel, type StatusLevel,
} from "../designer/pipelineShared";
/* The popup's sheet already solved spreadsheet paste: a quote-aware TSV parser
   and a paste that grows the grid to fit the block. Both are pure functions, so
   the panel widget reuses them rather than shipping a second parser that would
   drift from the first one the day either is fixed. */
import { parseClipboardTable, pasteIntoGrid } from "../designer/TaskSheetGrid";
import { shortDate } from "../designer/JourneyStagePanel";
import {
  useAdvancePipelineItemMutation,
  useCreatePipelineItemMutation,
  useRejectPipelineItemMutation,
  useUpdatePipelineItemMetaMutation,
} from "../../store/driveApi";
import { useGetTaskMetaQuery } from "../../store/taskTrackerHooks";
import { columnValue as sharedColumnValue } from "./boardFilter";
import type { PanelData, WidgetBodyProps } from "./types";

/* ── shared bits ─────────────────────────────────────────────────────────── */

const STATUS_HEX: Record<StatusLevel, string> = {
  "Working on it": "#f59e0b",
  Done: "#10b981",
  Stuck: "#ef4444",
  "Not Started": "#94a3b8",
  Open: "#64748b",
  [COMPLETION_PENDING_STATUS]: "#f97316",
  [COMPLETION_REJECTED_STATUS]: "#ef4444",
};

const PRIORITY_HEX: Record<PriorityLevel, string> = {
  Urgent: "#ef4444",
  High: "#f59e0b",
  Medium: "#6366f1",
  Low: "#64748b",
};

const SERIES = ["#6366f1", "#10b981", "#06b6d4", "#8b5cf6", "#f59e0b", "#3b82f6", "#14b8a6", "#64748b"];

function Empty({ icon: Icon = Inbox, children }: { icon?: typeof Inbox; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 py-5 text-center">
      <Icon className="h-4 w-4 text-slate-400/70 dark:text-dark-text3/70" />
      <p className="text-[10.5px] text-slate-400 dark:text-dark-text3 leading-relaxed max-w-[190px]">{children}</p>
    </div>
  );
}

/** Rounded share bar — one segment per non-zero slice. */
function ShareBar({ parts }: { parts: { value: number; color: string; label: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-dark-bg3" role="img"
         aria-label={shown.map((p) => `${p.label} ${p.value}`).join(", ")}>
      {shown.map((p) => (
        <div key={p.label} title={`${p.label}: ${p.value}`} style={{ width: `${(p.value / total) * 100}%`, background: p.color }}
             className="h-full transition-[width] duration-500 ease-out first:rounded-l-full last:rounded-r-full" />
      ))}
    </div>
  );
}

function ChartTip({ active, payload }: { active?: boolean; payload?: { name?: string; value?: number; payload?: { name?: string } }[] }) {
  if (!active || !payload?.length) return null;
  const p = payload[0];
  return (
    <div className="rounded-lg border border-slate-200 dark:border-dark-border2 bg-white/95 dark:bg-dark-bg2/95 px-2.5 py-1.5 text-[10px] font-semibold text-slate-800 dark:text-dark-text shadow-lg backdrop-blur">
      {p.payload?.name ?? p.name} · <span className="text-indigo-600 dark:text-dark-accent">{p.value}</span>
    </div>
  );
}

/* Settings are persisted JSON that can outlive the code that wrote them — a
   widget renamed `rows` from a row-count to a grid and every saved layout still
   carried the old number. Read arrays through these instead of trusting `??`,
   which happily passes a stale `8` straight through to `.map`. */
function arrayOf<T>(value: unknown, fallback: T[], isValid: (v: unknown) => boolean): T[] {
  return Array.isArray(value) && value.every(isValid) ? (value as T[]) : fallback;
}
const isString = (v: unknown) => typeof v === "string";
const strings = (value: unknown, fallback: string[]) => arrayOf(value, fallback, isString);

/* Widgets receive the already-filtered list, so counting is just a reduce. */
function countBy(items: PipelineItem[], key: (i: PipelineItem) => string) {
  const out = new Map<string, number>();
  for (const it of items) out.set(key(it), (out.get(key(it)) ?? 0) + 1);
  return out;
}

/* -- 1 . Progress & Status -----------------------------------------------
   One widget, three readings of the same numbers. They were two cards that
   both counted statuses and both divided by the same total, so a panel holding
   both spent two slots disagreeing about nothing. Which reading you want is a
   setting, which is why it persists with the rest of the layout rather than
   resetting to "overview" every time the panel remounts. */

type ProgressViewMode = "overview" | "breakdown" | "stages";

/* Used only when the board reports no stages of its own. The pipeline these
   panels sit beside has had these six for as long as it has existed, so an
   empty stage list means "not loaded yet", not "no stages". */
const FALLBACK_STAGE_NAMES = [
  "Assets Ready", "Image Generation", "Image Review",
  "Video Creation", "Video Review", "Completed",
];

export function ProgressStatusBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const view = (settings.view as ProgressViewMode) || "overview";

  const { pct, total, counts, stageRows } = useMemo(() => {
    const items = data.items;
    const n = items.length || 1;
    const sum = items.reduce((s, it) => s + getEffectiveProgress(it, data.stages.length), 0);

    /* The board's own stages, in its own order - a pipeline with four stages
       must not be measured against a ladder of six. getEffectiveProgress is
       already scaled by this same count, so both sides agree. */
    const names = data.stages.length
      ? [...data.stages].sort((a, b) => a.stage_order - b.stage_order).map((s) => s.name)
      : FALLBACK_STAGE_NAMES;

    const rows = names.map((name, i) => {
      const threshold = ((i + 1) / names.length) * 100;
      const reached = items.filter(
        (it) => getEffectiveProgress(it, data.stages.length) >= threshold,
      ).length;
      return {
        name,
        reached,
        pct: items.length ? Math.round((reached / items.length) * 100) : 0,
      };
    });

    return {
      pct: Math.round(sum / n),
      total: items.length,
      counts: countBy(items, (it) => getEffectiveStatus(it)),
      stageRows: rows,
    };
  }, [data]);

  if (!data.items.length) return <Empty>No tasks on the board yet.</Empty>;

  const R = 26, C = 2 * Math.PI * R;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-dark-bg3">
        {(["overview", "breakdown", "stages"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => onSettingsChange({ view: mode })}
            aria-pressed={view === mode}
            className={`flex-1 rounded-md py-1 text-[10px] font-bold capitalize transition-all ${
              view === mode
                ? "bg-white text-indigo-600 shadow-xs dark:bg-dark-bg2 dark:text-dark-accent"
                : "text-slate-500 hover:text-slate-800 dark:text-dark-text3 dark:hover:text-dark-text"
            }`}
          >
            {mode}
          </button>
        ))}
      </div>

      {view === "overview" && (
        <div className="flex items-center gap-3.5 pt-1">
          <div className="relative h-[68px] w-[68px] shrink-0">
            <svg viewBox="0 0 64 64" className="h-full w-full -rotate-90">
              <circle cx="32" cy="32" r={R} fill="none" strokeWidth="7"
                      className="stroke-slate-100 dark:stroke-dark-bg3" />
              <circle cx="32" cy="32" r={R} fill="none" strokeWidth="7" strokeLinecap="round"
                      stroke="url(#panelRing)" strokeDasharray={C}
                      strokeDashoffset={C - (C * pct) / 100}
                      style={{ transition: "stroke-dashoffset .7s cubic-bezier(.4,0,.2,1)" }} />
              <defs>
                <linearGradient id="panelRing" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#6366f1" /><stop offset="100%" stopColor="#a78bfa" />
                </linearGradient>
              </defs>
            </svg>
            <div className="absolute inset-0 grid place-items-center">
              <span className="text-[15px] font-semibold tracking-tight tabular-nums text-slate-800 dark:text-dark-text">
                {pct}%
              </span>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-dark-text3">
              <span>Total tasks</span>
              <span className="font-bold tabular-nums text-slate-800 dark:text-dark-text">{total}</span>
            </div>
            {([["Done", "Done"], ["Working", "Working on it"], ["Stuck", "Stuck"], ["Pending", "Not Started"]] as const).map(
              ([label, key]) => (
                <div key={label} className="flex items-center gap-2">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: STATUS_HEX[key as StatusLevel] }} />
                  <span className="text-[10.5px] text-slate-600 dark:text-dark-text2">{label}</span>
                  <span className="ml-auto text-[11px] font-semibold tabular-nums text-slate-800 dark:text-dark-text">
                    {counts.get(key) ?? 0}
                  </span>
                </div>
              ),
            )}
          </div>
        </div>
      )}

      {view === "breakdown" && (
        <div className="space-y-2.5 pt-1">
          <ShareBar parts={STATUS_LEVELS.map((s) => ({ label: s, value: counts.get(s) ?? 0, color: STATUS_HEX[s] }))} />
          <div className="grid grid-cols-2 gap-1.5">
            {STATUS_LEVELS.map((s) => {
              const n = counts.get(s) ?? 0;
              return (
                <div key={s}
                     className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-dark-border2/70 dark:bg-dark-bg3/60">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: STATUS_HEX[s] }} />
                  <span className="truncate text-[9.5px] text-slate-700 dark:text-dark-text2" title={s}>{s}</span>
                  <span className="ml-auto text-[10.5px] font-semibold tabular-nums text-slate-900 dark:text-dark-text">
                    {n}
                  </span>
                  <span className="shrink-0 text-[9px] tabular-nums text-slate-400 dark:text-dark-text3">
                    {total ? Math.round((n / total) * 100) : 0}%
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {view === "stages" && (
        <div className="space-y-2 pt-1">
          {stageRows.map((row, i) => (
            <div key={row.name} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="min-w-0 truncate font-semibold text-slate-700 dark:text-dark-text2" title={row.name}>
                  {i + 1}. {row.name}
                </span>
                <span className="shrink-0 font-bold tabular-nums text-slate-500 dark:text-dark-text3">
                  {row.reached}/{total} ({row.pct}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-dark-bg3">
                <div className="h-full rounded-full bg-indigo-600 transition-[width] duration-500 dark:bg-indigo-400"
                     style={{ width: `${row.pct}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---- Analytics chart options ---------------------------------------------
   The registry builds its settings form from these, and ChartBody draws its own
   pills from the same lists, so the two can never offer different choices. */

export const CHART_METRICS = [
  { value: "count", label: "How many tasks" },
  { value: "progress", label: "Average progress" },
];

/* Six groupings. Only "Over time" buckets by date, which is why the range pills
   below appear for it alone. */
export const CHART_GROUPS = [
  { value: "stage", label: "Stage" },
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "content", label: "Content type" },
  { value: "owner", label: "Owner" },
  { value: "time", label: "Over time" },
];

export const CHART_TYPES = [
  { value: "bar", label: "Bar" },
  { value: "area", label: "Graph" },
  { value: "donut", label: "Donut" },
];

/* `days` drives the bucketing: over 120 days the chart switches from weekly to
   monthly buckets, so a year reads as twelve months rather than fifty-two bars. */
export const RANGES = [
  { value: "30d", days: 30, label: "30d" },
  { value: "60d", days: 60, label: "60d" },
  { value: "90d", days: 90, label: "90d" },
  { value: "12m", days: 365, label: "12m" },
];

/** Axis and legend labels sit in a 340px panel, so a long stage or owner name
    is trimmed rather than allowed to overlap its neighbour. */
const short = (name: string) => (name.length > 12 ? `${name.slice(0, 11)}…` : name);

/* Analytics chart, following the pattern the product dashboard already uses:
   range pills on the right, a coloured legend carrying the actual totals, and
   a hide toggle — so a chart in the panel reads the same as a chart anywhere
   else in the product. */
export function ChartBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const metric = (settings.metric as string) || "count";
  const groupBy = (settings.groupBy as string) || "stage";
  const chartType = (settings.chartType as string) || "bar";
  const range = (settings.range as string) || "90d";
  const hidden = settings.hidden === true;

  const isTime = groupBy === "time";

  const rows = useMemo(() => {
    const measure = (list: PipelineItem[]) =>
      metric === "progress"
        ? Math.round(list.reduce((s, it) => s + getEffectiveProgress(it, data.stages.length), 0) / (list.length || 1))
        : list.length;

    if (isTime) {
      const days = RANGES.find((r) => r.value === range)?.days ?? 90;
      const monthly = days > 120;
      const now = new Date();
      const buckets: { name: string; value: number }[] = [];
      const steps = monthly ? 12 : Math.ceil(days / 7);

      for (let i = steps - 1; i >= 0; i--) {
        const start = new Date(now);
        const end = new Date(now);
        if (monthly) {
          start.setMonth(now.getMonth() - i, 1); start.setHours(0, 0, 0, 0);
          end.setMonth(now.getMonth() - i + 1, 0); end.setHours(23, 59, 59, 999);
        } else {
          start.setDate(now.getDate() - i * 7 - 6); start.setHours(0, 0, 0, 0);
          end.setDate(now.getDate() - i * 7); end.setHours(23, 59, 59, 999);
        }
        const inBucket = data.items.filter((it) => {
          const raw = it.due_date || it.created_at;
          if (!raw) return false;
          const d = new Date(raw);
          return !Number.isNaN(+d) && d >= start && d <= end;
        });
        buckets.push({
          name: monthly
            ? start.toLocaleDateString(undefined, { month: "short" })
            : `${start.getDate()}/${start.getMonth() + 1}`,
          value: measure(inBucket),
        });
      }
      return buckets;
    }

    if (groupBy === "stage") {
      return data.stages
        .slice()
        .sort((a, b) => a.stage_order - b.stage_order)
        .map((st) => ({
          name: short(st.name),
          value: measure(data.items.filter((it) => it.current_stage_order === st.stage_order)),
        }));
    }

    const key =
      groupBy === "status" ? (it: PipelineItem) => getEffectiveStatus(it)
      : groupBy === "priority" ? (it: PipelineItem) => getPriority(it)
      : groupBy === "content" ? (it: PipelineItem) => it.content_type?.trim() || "Unset"
      : (it: PipelineItem) => it.assigned_user?.trim() || "Unassigned";

    const groups = new Map<string, PipelineItem[]>();
    for (const it of data.items) {
      const k = key(it);
      groups.set(k, [...(groups.get(k) ?? []), it]);
    }
    return [...groups]
      .map(([name, list]) => ({ name, value: measure(list) }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6)
      .map((r) => ({ ...r, name: short(r.name) }));
  }, [data, groupBy, metric, range, isTime]);

  /* "Stage" is the default grouping but a board whose stages have not been set
     up returns nothing for it, which read as a broken widget. Fall back to
     status — every task always has one — rather than showing an empty box. */
  const usable = rows.some((r) => r.value > 0);
  const shownRows = useMemo(() => {
    if (usable) return rows;
    const counts = new Map<string, number>();
    for (const it of data.items) {
      const k = getEffectiveStatus(it);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts].map(([name, value]) => ({ name, value }));
  }, [usable, rows, data.items]);
  const fellBack = !usable && shownRows.some((r) => r.value > 0);

  const colorFor = (name: string, i: number) =>
    (fellBack || groupBy === "status") ? STATUS_HEX[name as StatusLevel] ?? SERIES[i % SERIES.length]
    : groupBy === "priority" ? PRIORITY_HEX[name as PriorityLevel] ?? SERIES[i % SERIES.length]
    : SERIES[i % SERIES.length];

  const effectiveGroup = fellBack ? "status" : groupBy;
  const total = shownRows.reduce((s, r) => s + r.value, 0);
  const peak = shownRows.reduce((m, r) => Math.max(m, r.value), 0);
  const axis = { fontSize: 8.5, fill: "currentColor" };
  const yAxis = <YAxis width={26} allowDecimals={false} tick={axis} axisLine={false} tickLine={false} />;

  return (
    <div className="space-y-2">
      {/* Controls, in the order you reach for them: what it groups by, how it
          is drawn, and — only when the grouping is time-based — which window.
          The range pills used to sit there permanently and do nothing for the
          other five groupings, which is what made the widget feel dead. */}
      <div className="space-y-1.5 border-b border-slate-200 pb-2 dark:border-dark-border2/50">
        <div className="flex flex-wrap items-center gap-1">
          {CHART_GROUPS.map((g) => (
            <button
              key={g.value}
              onClick={() => onSettingsChange({ groupBy: g.value })}
              className={`rounded-full border px-2 py-0.5 text-[9px] font-semibold transition-all ${
                effectiveGroup === g.value
                  ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                  : "border-slate-200 text-slate-500 hover:text-slate-800 dark:border-dark-border2/70 dark:text-dark-text3 dark:hover:text-dark-text2"
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-dark-border2/70 dark:bg-dark-bg3/60">
            {([["bar", "Bar"], ["area", "Graph"], ["donut", "Donut"]] as const).map(([value, label]) => {
              const on = value === "area" ? chartType === "area" || chartType === "line" : chartType === value;
              return (
                <button
                  key={value}
                  onClick={() => onSettingsChange({ chartType: value })}
                  className={`rounded-md px-2 py-0.5 text-[9px] font-semibold transition-all ${
                    on
                      ? "bg-indigo-600 text-white shadow-xs dark:bg-dark-accent"
                      : "text-slate-500 hover:text-slate-900 dark:text-dark-text3 dark:hover:text-dark-text"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {isTime && (
            <div className="flex items-center gap-1">
              {RANGES.map((r) => (
                <button
                  key={r.value}
                  onClick={() => onSettingsChange({ range: r.value })}
                  className={`rounded-full border px-2 py-0.5 text-[9px] font-semibold transition-all ${
                    range === r.value
                      ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                      : "border-slate-200 text-slate-500 hover:text-slate-800 dark:border-dark-border2/70 dark:text-dark-text3 dark:hover:text-dark-text2"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}

          <button
            onClick={() => onSettingsChange({ hidden: !hidden })}
            className="inline-flex items-center gap-1 text-[9.5px] font-medium text-slate-500 transition-colors hover:text-indigo-600 dark:text-dark-text3 dark:hover:text-dark-accent"
          >
            {hidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            {hidden ? "Show" : "Hide"}
          </button>
        </div>
      </div>

      {/* legend carries the real numbers, like Views / Sold on the dashboard */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[10px] text-slate-500 dark:text-dark-text3">
          {metric === "progress" ? "Average" : "Total"}:{" "}
          <span className="font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">
            {metric === "progress" ? `${Math.round(total / (shownRows.length || 1))}%` : total.toLocaleString()}
          </span>
        </span>
        <span className="text-[10px] text-slate-500 dark:text-dark-text3">
          Peak: <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{peak.toLocaleString()}</span>
        </span>
        {fellBack && (
          <span className="text-[9px] text-amber-600 dark:text-amber-400">
            No stages set up — showing status
          </span>
        )}
      </div>

      {hidden ? (
        <p className="rounded-lg border border-dashed border-slate-200 dark:border-dark-border2 py-4 text-center text-[10px] text-slate-400 dark:text-dark-text3">
          Graph hidden
        </p>
      ) : !shownRows.some((r) => r.value > 0) ? (
        <Empty>Nothing to chart for this grouping yet.</Empty>
      ) : (
        <div className="h-[168px] w-full text-slate-400 dark:text-dark-text3">
          <ResponsiveContainer width="100%" height="100%">
            {chartType === "donut" ? (
              <PieChart>
                <Pie data={shownRows} dataKey="value" nameKey="name" innerRadius={32} outerRadius={54} paddingAngle={2} stroke="none">
                  {shownRows.map((r, i) => <Cell key={r.name} fill={colorFor(r.name, i)} />)}
                </Pie>
                <Tooltip content={<ChartTip />} />
              </PieChart>
            ) : chartType === "line" ? (
              <LineChart data={shownRows} margin={{ top: 6, right: 6, left: -6, bottom: 0 }}>
                <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                {yAxis}
                <Tooltip content={<ChartTip />} cursor={{ stroke: "#6366f1", strokeOpacity: 0.3 }} />
                <Line type="monotone" dataKey="value" stroke="#6366f1" strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
              </LineChart>
            ) : chartType === "area" ? (
              <AreaChart data={shownRows} margin={{ top: 6, right: 6, left: -6, bottom: 0 }}>
                <defs>
                  <linearGradient id="panelArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#6366f1" stopOpacity={0.55} />
                    <stop offset="100%" stopColor="#6366f1" stopOpacity={0.04} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                {yAxis}
                <Tooltip content={<ChartTip />} cursor={{ stroke: "#6366f1", strokeOpacity: 0.3 }} />
                <Area type="monotone" dataKey="value" stroke="#6366f1" strokeWidth={2} fill="url(#panelArea)" />
              </AreaChart>
            ) : (
              <BarChart data={shownRows} margin={{ top: 6, right: 6, left: -6, bottom: 0 }} barCategoryGap="26%">
                <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} interval={0} />
                {yAxis}
                <Tooltip content={<ChartTip />} cursor={{ fill: "rgba(99,102,241,.10)" }} />
                <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                  {shownRows.map((r, i) => <Cell key={r.name} fill={colorFor(r.name, i)} />)}
                </Bar>
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/* ── 4 · Date range ──────────────────────────────────────────────────────── */

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function presetRange(preset: string): [string, string] {
  const now = new Date();
  if (preset === "month") return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), iso(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
  const day = now.getDay();
  const monday = new Date(now); monday.setDate(now.getDate() - ((day + 6) % 7));
  const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
  return [iso(monday), iso(sunday)];
}

export function DateBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const field = (settings.field as keyof PipelineItem) || "due_date";
  const preset = (settings.preset as string) || "week";
  const [dStart, dEnd] = presetRange(preset === "custom" ? "week" : preset);
  const start = (settings.start as string) || dStart;
  const end = (settings.end as string) || dEnd;
  const applyToBoard = settings.applyToBoard === true;

  const matches = useMemo(
    () => data.items.filter((it) => {
      const v = it[field] as string | null | undefined;
      return !!v && v >= start && v <= end;
    }).length,
    [data.items, field, start, end],
  );


  return (
    <div className="space-y-4">
      <div className="border-t border-slate-200 pt-4 dark:border-dark-border2">
        <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Option 1 · Product reporting range</p>
        <ProductDateRangeControl settings={settings} onSettingsChange={onSettingsChange} />
      </div>

      <div className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-dark-border2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Option 2 · Detailed date range</p>
      <div className="flex gap-1.5">
        {(["week", "month", "custom"] as const).map((p) => (
          <button key={p} onClick={() => {
            const [s, e] = presetRange(p === "custom" ? "week" : p);
            onSettingsChange(p === "custom" ? { preset: p } : { preset: p, start: s, end: e });
          }}
            className={`rounded-full border px-2.5 py-1 text-[9.5px] font-bold capitalize transition-all ${
              preset === p
                ? "border-dark-accent/50 bg-indigo-500/10 dark:bg-dark-accent/15 text-indigo-600 dark:text-dark-accent"
                : "border-slate-200 dark:border-dark-border2/70 bg-slate-50 dark:bg-dark-bg3/60 text-slate-400 dark:text-dark-text3 hover:text-slate-700 dark:hover:text-dark-text2"
            }`}>
            {p === "week" ? "This week" : p}
          </button>
        ))}
      </div>

      <CustomDateRangePicker startDate={start} endDate={end} inline onChange={(s, e) => onSettingsChange({ start: s, end: e, preset: "custom" })} />

      <div className="flex items-center gap-1.5 text-[9.5px] text-slate-400 dark:text-dark-text3">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        <span className="tabular-nums">{matches}</span> of <span className="tabular-nums">{data.items.length}</span> tasks match
        <span className="ml-auto font-mono text-[9px] text-slate-400/80 dark:text-dark-text3/80">{String(field)}</span>
      </div>

      {/* A range is never empty, so this one narrows the board only when asked.
          The other filters are opt-in by having nothing selected. */}
      <button
        onClick={() => onSettingsChange({ applyToBoard: !applyToBoard })}
        aria-pressed={applyToBoard}
        className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[9.5px] font-bold transition-colors ${
          applyToBoard
            ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-dark-border2/70 dark:bg-dark-bg3/60 dark:text-dark-text3 dark:hover:text-dark-text2"
        }`}
      >
        <Filter className="h-3 w-3" />
        {applyToBoard ? "Filtering the board" : "Filter the board with this"}
      </button>
      </div>


    </div>
  );
}

/* ── 5 · Workload by owner ───────────────────────────────────────────────── */


/* Compact period control for product/report views. It mirrors the product page's
   date selector while remaining reusable on any board or template. */
function ProductDateRangeControl({ settings, onSettingsChange }: Pick<WidgetBodyProps, "settings" | "onSettingsChange">) {
  const range = String(settings.range || "all");
  const quickRanges = [
    { value: "30d", label: "30d" },
    { value: "60d", label: "60d" },
    { value: "90d", label: "90d" },
    { value: "12m", label: "12m" },
  ];
  const rangeLabels: Record<string, string> = {
    all: "All time",
    "30d": "Last 30 days",
    "60d": "Last 60 days",
    "90d": "Last 90 days",
    "12m": "Last 12 months",
  };

  return (
    <div className="space-y-3">
      <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-dark-border2 dark:bg-dark-bg3/60">
        {quickRanges.map((option) => (
          <button key={option.value} type="button" onClick={() => onSettingsChange({ range: option.value })} className={`rounded-md px-2.5 py-1.5 text-[10px] font-bold transition-colors ${range === option.value ? "bg-indigo-500/15 text-indigo-700 shadow-sm dark:bg-dark-accent/20 dark:text-dark-accent" : "text-slate-500 hover:text-slate-800 dark:text-dark-text3 dark:hover:text-dark-text"}`}>
            {option.label}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-dark-border2 dark:bg-dark-bg3/50">
        <CalendarDays className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-dark-text3" />
        <select value={range} onChange={(event) => onSettingsChange({ range: event.target.value })} className="min-w-0 flex-1 bg-transparent text-[11px] font-semibold text-slate-700 outline-none dark:text-dark-text" aria-label="Product date range">
          {Object.entries(rangeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <p className="text-[10px] text-slate-400 dark:text-dark-text3">Product metrics will use {rangeLabels[range] || "All time"}.</p>
    </div>
  );
}export function AssigneeBody({ data }: WidgetBodyProps) {
  const rows = useMemo(
    () => [...countBy(data.items, (it) => it.assigned_user?.trim() || "Unassigned")]
      .sort((a, b) => b[1] - a[1]).slice(0, 5),
    [data.items],
  );
  const max = rows[0]?.[1] || 1;
  if (!rows.length) return <Empty>Nobody is assigned yet.</Empty>;

  return (
    <div className="space-y-2">
      {rows.map(([name, n], i) => (
        <div key={name} className="flex items-center gap-2">
          <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full text-[9px] font-semibold text-white"
                style={{ background: SERIES[i % SERIES.length] }}>
            {name.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="truncate text-[10.5px] font-semibold text-slate-800 dark:text-dark-text">{name}</span>
              <span className="ml-auto text-[10px] font-semibold tabular-nums text-slate-600 dark:text-dark-text2">{n}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-dark-bg3">
              <div className="h-full rounded-full transition-[width] duration-500"
                   style={{ width: `${(n / max) * 100}%`, background: SERIES[i % SERIES.length] }} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ── 6 · Quick links ─────────────────────────────────────────────────────── */

type LinkRow = { label: string; url: string };

export function LinksBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const links = arrayOf<LinkRow>(settings.links, [], (l) => !!l && typeof l === "object" && typeof (l as LinkRow).url === "string");
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");

  const add = () => {
    const u = url.trim();
    if (!u) return;
    onSettingsChange({ links: [...links, { label: label.trim() || u.replace(/^https?:\/\//, "").slice(0, 28), url: u }] });
    setLabel(""); setUrl("");
  };

  return (
    <div className="space-y-2">
      {links.map((l, i) => (
        <div key={`${l.url}-${i}`} className="group flex items-center gap-2 rounded-lg border border-slate-200 dark:border-dark-border2/70 bg-slate-50 dark:bg-dark-bg3/60 px-2.5 py-1.5">
          <span className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded bg-indigo-500/10 dark:bg-dark-accent/15 text-[9px]">🔗</span>
          <a href={l.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-slate-800 dark:text-dark-text hover:text-indigo-600 dark:hover:text-dark-accent">
            {l.label}
          </a>
          <ExternalLink className="h-3 w-3 shrink-0 text-slate-400 dark:text-dark-text3" />
          <button onClick={() => onSettingsChange({ links: links.filter((_, j) => j !== i) })}
                  title="Remove link"
                  className="shrink-0 text-slate-400 dark:text-dark-text3 opacity-0 transition-opacity hover:text-rose-400 group-hover:opacity-100">
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      ))}

      <div className="space-y-1.5 rounded-lg border border-dashed border-slate-200 dark:border-dark-border2 p-2">
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name (optional)"
               className="w-full rounded-md border border-slate-200 dark:border-dark-border2/70 bg-white dark:bg-dark-bg px-2 py-1 text-[10.5px] text-slate-800 dark:text-dark-text outline-none placeholder:text-slate-400 dark:placeholder:text-dark-text3 focus:border-indigo-500 dark:focus:border-dark-accent" />
        <div className="flex gap-1.5">
          <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()}
                 placeholder="Paste a link…"
                 className="min-w-0 flex-1 rounded-md border border-slate-200 dark:border-dark-border2/70 bg-white dark:bg-dark-bg px-2 py-1 text-[10.5px] text-slate-800 dark:text-dark-text outline-none placeholder:text-slate-400 dark:placeholder:text-dark-text3 focus:border-indigo-500 dark:focus:border-dark-accent" />
          <button onClick={add} disabled={!url.trim()}
                  className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md bg-indigo-600 dark:bg-dark-accent text-white transition-opacity disabled:opacity-40">
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── 7 · Sheet view ──────────────────────────────────────────────────────── */

/* Sheet Note, matching the grid the product dashboard already uses: a row
   gutter, deletable columns, a + to add one, and "Add row" underneath.

   It is a free-form sheet rather than a read-only dump of the tasks — that is
   what the popup in the product dashboard is, and keeping the two identical
   means nobody has to learn a second thing. Cell contents live in the widget's
   own settings, so they ride the same auto-save as the rest of the panel. */
type SheetState = { columns: string[]; rows: string[][] };

const DEFAULT_SHEET: SheetState = {
  columns: ["Tab1", "Column 2", "Column 3"],
  rows: [["", "", ""], ["", "", ""], ["", "", ""], ["", "", ""]],
};

function SheetChrome({ name, url, note }: { name: string; url: string; note: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0">
        <p className="text-[8.5px] font-medium uppercase tracking-[0.1em] text-indigo-600 dark:text-indigo-400">Sheet note</p>
        <p className="truncate text-[10px] text-slate-700 dark:text-dark-text2">{name}</p>
      </div>
      <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[8.5px] font-medium text-emerald-600 dark:text-emerald-400">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {note}
      </span>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" title="Open the sheet" aria-label="Open the sheet"
           className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md border border-slate-200 text-slate-500 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:text-dark-accent">
          <ExternalLink className="h-3 w-3" />
        </a>
      ) : null}
    </div>
  );
}

/* Where a column's data comes from when the sheet is in "board" mode. */
export const SHEET_FIELDS = [
  { value: "task", label: "Task" },
  { value: "owner", label: "Owner" },
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "due", label: "Due date" },
  { value: "progress", label: "Progress %" },
  { value: "stage", label: "Stage" },
];

export const SHEET_MODES = [
  { value: "manual", label: "Type it myself" },
  { value: "board", label: "Fill from the board" },
];

function boardCell(field: string, it: PipelineItem, data: PanelData): string {
  switch (field) {
    case "owner": return it.assigned_user?.trim() || "—";
    case "status": return getEffectiveStatus(it);
    case "priority": return getPriority(it);
    case "due": return it.due_date || "—";
    case "progress": return `${getEffectiveProgress(it, data.stages.length)}%`;
    case "stage": return data.stages.find((s) => s.stage_order === it.current_stage_order)?.name || "—";
    default: return it.image_label || `#${it.id}`;
  }
}

export function SheetBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  /* Declared before the board-mode early return so the hook order is stable
     whichever mode the widget is in. */
  const [pasteNote, setNote] = useState("");
  const setPasteNote = (message: string) => {
    setNote(message);
    /* A paste into a narrow side panel can scroll the landing cells out of
       sight, so say how much arrived — then get out of the way. */
    window.setTimeout(() => setNote(""), 2600);
  };

  const mode = (settings.mode as string) || "manual";
  const boardFields = strings(settings.fields, ["task", "owner", "status", "progress"]);
  const columns = strings(settings.columns, DEFAULT_SHEET.columns);
  /* An earlier version of this widget stored `rows` as a row *count*, so a
     saved layout can hand us a number here. */
  const rows = arrayOf<string[]>(settings.rows, DEFAULT_SHEET.rows, (r) => Array.isArray(r));
  const sheetName = (settings.sheetName as string) || "Sheet1";
  const sheetUrl = (settings.sheetUrl as string) || "";

  /* Board mode is a read-only projection of the tasks, so it shares the chrome
     but not the editing affordances — nothing here is the user's to type. */
  if (mode === "board") {
    const fields = boardFields.length ? boardFields : ["task"];
    const tmpl = `28px repeat(${fields.length}, minmax(72px, 1fr))`;
    return (
      <div className="space-y-2">
        <SheetChrome name={sheetName} url={sheetUrl} note="Live from the board" />
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-dark-border2">
          <div className="min-w-max">
            <div className="grid bg-slate-50 dark:bg-dark-bg3/70" style={{ gridTemplateColumns: tmpl }}>
              <div className="border-b border-r border-slate-200 px-1.5 py-1.5 text-center text-[8.5px] font-medium uppercase tracking-wider text-slate-400 dark:border-dark-border2 dark:text-dark-text3">
                #
              </div>
              {fields.map((f) => (
                <div key={f} className="border-b border-r border-slate-200 px-1.5 py-1.5 text-[8.5px] font-medium uppercase tracking-wider text-slate-500 dark:border-dark-border2 dark:text-dark-text3">
                  {SHEET_FIELDS.find((x) => x.value === f)?.label ?? f}
                </div>
              ))}
            </div>
            {data.items.slice(0, 12).map((it, i) => (
              <div key={it.id} className="grid" style={{ gridTemplateColumns: tmpl }}>
                <div className="border-b border-r border-slate-200 bg-slate-50/60 px-1.5 py-1.5 text-center text-[9px] tabular-nums text-slate-400 dark:border-dark-border2 dark:bg-dark-bg3/40 dark:text-dark-text3">
                  {i + 1}
                </div>
                {fields.map((f) => (
                  <div key={f} className="truncate border-b border-r border-slate-200 bg-white px-1.5 py-1.5 text-[10px] text-slate-800 dark:border-dark-border2 dark:bg-dark-bg2/40 dark:text-dark-text">
                    {boardCell(f, it, data)}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        {data.items.length > 12 && (
          <p className="text-center text-[9px] text-slate-400 dark:text-dark-text3">+{data.items.length - 12} more rows on the board</p>
        )}
      </div>
    );
  }

  /* Rows are stored ragged-safe: a row shorter than the header still renders,
     which matters because adding a column must not rewrite every row. */
  const cell = (r: number, c: number) => rows[r]?.[c] ?? "";

  const write = (next: Partial<SheetState>) =>
    onSettingsChange({ columns, rows, ...next });

  const setCell = (r: number, c: number, value: string) => {
    const nextRows = rows.map((row, ri) => {
      if (ri !== r) return row;
      const copy = [...row];
      while (copy.length < columns.length) copy.push("");
      copy[c] = value;
      return copy;
    });
    write({ rows: nextRows });
  };

  const renameColumn = (c: number, value: string) =>
    write({ columns: columns.map((h, i) => (i === c ? value : h)) });

  const addColumn = () =>
    write({ columns: [...columns, `Column ${columns.length + 1}`], rows: rows.map((r) => [...r, ""]) });

  const removeColumn = (c: number) =>
    write({ columns: columns.filter((_, i) => i !== c), rows: rows.map((r) => r.filter((_, i) => i !== c)) });

  const addRow = () => write({ rows: [...rows, columns.map(() => "")] });
  const removeRow = (r: number) => write({ rows: rows.filter((_, i) => i !== r) });

  /* Paste a block from Google Sheets or Excel anywhere in the grid and it lands
     in the same shape, widening the widget rather than clipping whatever has no
     column yet. A paste with no tab and no newline is an ordinary single-cell
     paste and is left to the browser. */
  const onCellPaste = (event: React.ClipboardEvent, r: number, c: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text || (!text.includes("\t") && !text.includes("\n"))) return;
    event.preventDefault();
    const block = parseClipboardTable(text);
    const grown = pasteIntoGrid({ headers: columns, rows }, r, c, block);
    write({ columns: grown.headers, rows: grown.rows });
    const wide = Math.max(...block.map((line) => line.length));
    setPasteNote(
      `Pasted ${block.length} row${block.length === 1 ? "" : "s"} × ${wide} column${wide === 1 ? "" : "s"}`,
    );
  };

  /* Pasting onto a heading treats the first line as the headings and everything
     under it as data — the shape a sheet selection that included its header row
     actually has. */
  const onHeaderPaste = (event: React.ClipboardEvent, c: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text || (!text.includes("\t") && !text.includes("\n"))) return;
    event.preventDefault();
    const [head, ...body] = parseClipboardTable(text);
    const grown = pasteIntoGrid(
      { headers: columns, rows },
      0,
      c,
      body.length ? body : [columns.map(() => "")],
    );
    write({
      columns: grown.headers.map((h, i) => (i >= c && head[i - c] !== undefined ? head[i - c] : h)),
      rows: body.length ? grown.rows : rows,
    });
    setPasteNote(`Pasted ${head.length} column${head.length === 1 ? "" : "s"} with headings`);
  };

  const template = `34px repeat(${columns.length}, minmax(88px, 1fr)) 28px`;

  return (
    <div className="space-y-2">
      <SheetChrome name={sheetName} url={sheetUrl} note="Auto-Sync" />

      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[9px] text-slate-400 dark:text-dark-text3">
          Paste straight from Google Sheets or Excel — it grows to fit.
        </p>
        <span className="shrink-0 text-[9px] font-medium tabular-nums text-slate-400 dark:text-dark-text3">
          {rows.length} × {columns.length}
        </span>
        {pasteNote && (
          <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
            {pasteNote}
          </span>
        )}
      </div>

      {/* grid */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-dark-border2">
        <div className="min-w-max">
          {/* header */}
          <div className="grid bg-slate-50 dark:bg-dark-bg3/70" style={{ gridTemplateColumns: template }}>
            <div className="border-b border-r border-slate-200 px-1.5 py-1.5 text-center text-[8.5px] font-semibold uppercase tracking-wider text-slate-400 dark:border-dark-border2 dark:text-dark-text3">
              Row
            </div>
            {columns.map((h, c) => (
              <div key={c} className="group flex items-center gap-1 border-b border-r border-slate-200 px-1.5 py-1 dark:border-dark-border2">
                <input
                  value={h}
                  onChange={(e) => renameColumn(c, e.target.value)}
                  onPaste={(e) => onHeaderPaste(e, c)}
                  aria-label={`Column ${c + 1} name`}
                  className="min-w-0 flex-1 bg-transparent text-[8.5px] font-semibold uppercase tracking-wider text-slate-500 outline-none focus:text-indigo-600 dark:text-dark-text3 dark:focus:text-dark-accent"
                />
                {columns.length > 1 && (
                  <button
                    onClick={() => removeColumn(c)}
                    title={`Delete ${h || `column ${c + 1}`}`}
                    className="shrink-0 text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover:opacity-100 dark:text-dark-text3"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            ))}
            <button
              onClick={addColumn}
              title="Add column"
              className="grid place-items-center border-b border-slate-200 text-slate-400 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:bg-dark-accent/10 dark:hover:text-dark-accent"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>

          {/* body */}
          {rows.map((_, r) => (
            <div key={r} className="group grid" style={{ gridTemplateColumns: template }}>
              <div className="border-b border-r border-slate-200 bg-slate-50/60 px-1.5 py-1.5 text-center text-[9px] font-semibold tabular-nums text-slate-400 dark:border-dark-border2 dark:bg-dark-bg3/40 dark:text-dark-text3">
                {r + 1}
              </div>
              {columns.map((_, c) => (
                <input
                  key={c}
                  value={cell(r, c)}
                  onChange={(e) => setCell(r, c, e.target.value)}
                  onPaste={(e) => onCellPaste(e, r, c)}
                  aria-label={`Row ${r + 1}, ${columns[c]}`}
                  className="min-w-0 border-b border-r border-slate-200 bg-white px-1.5 py-1.5 text-[10px] text-slate-800 outline-none transition-shadow focus:relative focus:z-10 focus:shadow-[inset_0_0_0_1.5px_rgb(99_102_241)] dark:border-dark-border2 dark:bg-dark-bg2/40 dark:text-dark-text"
                />
              ))}
              <button
                onClick={() => removeRow(r)}
                title={`Delete row ${r + 1}`}
                className="grid place-items-center border-b border-slate-200 text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover:opacity-100 dark:border-dark-border2 dark:text-dark-text3"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <button
        onClick={addRow}
        className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 py-1.5 text-[10px] font-bold text-slate-500 transition-colors hover:border-indigo-500 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent"
      >
        <Plus className="h-3 w-3" /> Add row
      </button>
    </div>
  );
}

/* ── 8 · Approvals ───────────────────────────────────────────────────────── */

export function ApprovalsBody({ data }: WidgetBodyProps) {
  /* These two buttons used to carry no onClick at all — the queue read
     correctly and then did nothing, which is worse than not offering the
     action. Same endpoints the pipeline board uses, so an approval from here
     and one from there are the same operation. */
  const [advanceItem, { isLoading: approving }] = useAdvancePipelineItemMutation();
  const [rejectItem, { isLoading: rejecting }] = useRejectPipelineItemMutation();
  const [actionError, setActionError] = useState<string | null>(null);
  const busy = approving || rejecting;

  const pending = useMemo(() => {
    const approvalOrders = new Set(
      data.stages.filter((s) => s.stage_type === 'approval').map((s) => s.stage_order),
    );
    return data.items.filter((it) => approvalOrders.has(it.current_stage_order) && it.status !== 'completed');
  }, [data]);

  if (!pending.length) return <Empty icon={Check}>Nothing waiting on an approval right now.</Empty>;

  const current = pending[0];
  const behind = pending.length - 1;
  const stage = data.stages.find((s) => s.stage_order === current.current_stage_order)?.name ?? 'Approval';

  return (
    <div className='space-y-2'>
      <div className='flex items-baseline gap-2'>
        <span className='truncate text-[11px] font-medium text-slate-800 dark:text-dark-text'>
          {current.image_label || `#${current.id}`}
        </span>
        <span className='ml-auto shrink-0 rounded-full bg-amber-500/10 px-2 py-0.5 text-[9px] font-medium text-amber-500'>
          {stage}
        </span>
      </div>

      <div className='flex gap-1.5'>
        <button
          disabled={busy}
          onClick={async () => {
            setActionError(null);
            try {
              await advanceItem({ itemId: current.id, action: "approve" }).unwrap();
            } catch (err) {
              setActionError(err instanceof Error ? err.message : "Could not approve that.");
            }
          }}
          className='flex flex-1 items-center justify-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 py-1.5 text-[10px] font-medium text-emerald-500 transition-colors hover:bg-emerald-500/20 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none'
        >
          <Check className='h-3 w-3' /> Approve
        </button>
        <button
          disabled={busy}
          onClick={async () => {
            setActionError(null);
            try {
              await rejectItem(current.id).unwrap();
            } catch (err) {
              setActionError(err instanceof Error ? err.message : "Could not reject that.");
            }
          }}
          className='flex flex-1 items-center justify-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 py-1.5 text-[10px] font-medium text-rose-500 transition-colors hover:bg-rose-500/20 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none'
        >
          <X className='h-3 w-3' /> Reject
        </button>
      </div>

      {actionError && <p className='text-center text-[9px] text-rose-500'>{actionError}</p>}

      {behind > 0 && (
        <p className='text-center text-[9px] text-slate-400 dark:text-dark-text3'>{behind.toLocaleString()} more behind this one</p>
      )}
    </div>
  );
}


/* ── 9 · Notes ───────────────────────────────────────────────────────────── */

export function NotesBody({ settings, onSettingsChange }: WidgetBodyProps) {
  return (
    <textarea
      value={(settings.text as string) || ""}
      onChange={(e) => onSettingsChange({ text: e.target.value })}
      placeholder="Jot anything here — it stays on your panel."
      rows={4}
      className="w-full resize-none rounded-lg border border-slate-200 dark:border-dark-border2/70 bg-slate-50 dark:bg-dark-bg3/60 px-2.5 py-2 text-[10.5px] leading-relaxed text-slate-800 dark:text-dark-text outline-none placeholder:text-slate-400 dark:placeholder:text-dark-text3 focus:border-indigo-500 dark:focus:border-dark-accent"
    />
  );
}

/* ── 10 · Priority mix ───────────────────────────────────────────────────── */

export function PriorityBody({ data }: WidgetBodyProps) {
  const counts = useMemo(() => countBy(data.items, (it) => getPriority(it)), [data.items]);
  if (!data.items.length) return <Empty>No tasks to weigh up.</Empty>;

  return (
    <div className="space-y-2.5">
      <ShareBar parts={PRIORITY_LEVELS.map((p) => ({ label: p, value: counts.get(p) ?? 0, color: PRIORITY_HEX[p] }))} />
      <div className="flex flex-wrap gap-1.5">
        {PRIORITY_LEVELS.map((p) => (
          <span key={p} className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[9.5px] font-semibold"
                style={{ borderColor: `${PRIORITY_HEX[p]}55`, color: PRIORITY_HEX[p], background: `${PRIORITY_HEX[p]}14` }}>
            {p}<span className="font-semibold tabular-nums">{counts.get(p) ?? 0}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/* ── 11 · Prompt Fields ─────────────────────────────────────────────────── */

/* Each chip is a real shot-setup column on the item, not a label. The count is
   how many tasks actually carry a value there, so an empty column is visible
   before someone builds a prompt out of it. */
const PROMPT_FIELDS: { key: keyof PipelineItem; label: string }[] = [
  { key: "scene", label: "Scene" },
  { key: "time_of_day", label: "Time of day" },
  { key: "lighting", label: "Lighting" },
  { key: "camera", label: "Camera" },
  { key: "style", label: "Style" },
  { key: "movement", label: "Movement" },
  { key: "model_pose", label: "Pose" },
  { key: "quality", label: "Quality" },
];

const cell = (it: PipelineItem, key: keyof PipelineItem) => {
  const v = it[key];
  return typeof v === "string" ? v.trim() : "";
};

export function PromptFieldsBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const active = strings(settings.activeChips, ["scene", "lighting", "quality"]);
  const selected = new Set(active);

  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const f of PROMPT_FIELDS) out.set(f.key as string, data.items.filter((it) => cell(it, f.key)).length);
    return out;
  }, [data.items]);

  /* Preview off the most recently created task that has any of the chosen
     columns filled — an empty preview would say nothing about the data. */
  const sample = useMemo(() => {
    if (!active.length) return null;
    const withValues = data.items.filter((it) => active.some((k) => cell(it, k as keyof PipelineItem)));
    if (!withValues.length) return null;
    const it = withValues.slice().sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))[0];
    return {
      label: it.image_label || `#${it.id}`,
      text: active.map((k) => cell(it, k as keyof PipelineItem)).filter(Boolean).join(", "),
    };
  }, [data.items, active]);

  const toggle = (key: string) =>
    onSettingsChange({
      activeChips: selected.has(key) ? active.filter((k) => k !== key) : [...active, key],
    });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {PROMPT_FIELDS.map(({ key, label }) => {
          const on = selected.has(key as string);
          const n = counts.get(key as string) ?? 0;
          return (
            <button
              key={key as string}
              onClick={() => toggle(key as string)}
              aria-pressed={on}
              title={`${n} of ${data.items.length} tasks have ${label} filled`}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-semibold transition-all ${
                on
                  ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                  : "border-slate-200 bg-slate-50 text-slate-500 hover:text-slate-800 dark:border-dark-border2/70 dark:bg-dark-bg3/60 dark:text-dark-text3 dark:hover:text-dark-text2"
              }`}
            >
              {label}
              <span className={`tabular-nums ${n ? "" : "opacity-40"}`}>{n}</span>
            </button>
          );
        })}
      </div>

      {sample ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-dark-border2/70 dark:bg-dark-bg3/50">
          <p className="truncate text-[9px] font-bold uppercase tracking-wider text-slate-400 dark:text-dark-text3">
            {sample.label}
          </p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-slate-700 dark:text-dark-text2">{sample.text}</p>
        </div>
      ) : (
        <Empty icon={Wand2}>
          {active.length ? "No task has these columns filled in yet." : "Pick a column to preview its prompt text."}
        </Empty>
      )}
    </div>
  );
}

/* ── 19 · Sticky notes ───────────────────────────────────────────────────── */

type Sticky = { id: string; text: string; color: string };

/* Paper colours, not UI colours — a sticky should look like the thing it is
   imitating, and the same five read on both themes. */
const STICKY_COLORS = [
  { key: "amber", face: "bg-amber-200/90 dark:bg-amber-300/80", edge: "bg-amber-300 dark:bg-amber-400/80" },
  { key: "lime", face: "bg-lime-200/90 dark:bg-lime-300/80", edge: "bg-lime-300 dark:bg-lime-400/80" },
  { key: "sky", face: "bg-sky-200/90 dark:bg-sky-300/80", edge: "bg-sky-300 dark:bg-sky-400/80" },
  { key: "rose", face: "bg-rose-200/90 dark:bg-rose-300/80", edge: "bg-rose-300 dark:bg-rose-400/80" },
  { key: "violet", face: "bg-violet-200/90 dark:bg-violet-300/80", edge: "bg-violet-300 dark:bg-violet-400/80" },
];

const colorOf = (key: string) => STICKY_COLORS.find((c) => c.key === key) ?? STICKY_COLORS[0];
const isSticky = (v: unknown) => !!v && typeof v === "object" && typeof (v as Sticky).text === "string";

export function StickyNotesBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const notes = arrayOf<Sticky>(settings.notes, [], isSticky);
  const [dragFrom, setDragFrom] = useState<number | null>(null);

  const write = (next: Sticky[]) => onSettingsChange({ notes: next });

  const add = () =>
    write([
      ...notes,
      {
        id: Math.random().toString(36).slice(2, 9),
        text: "",
        /* Cycle the colours so a wall of notes is never all one shade. */
        color: STICKY_COLORS[notes.length % STICKY_COLORS.length].key,
      },
    ]);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        {notes.map((note, i) => {
          const tone = colorOf(note.color);
          return (
            <div
              key={note.id}
              onDragOver={(e) => { if (dragFrom !== null) e.preventDefault(); }}
              onDrop={() => {
                if (dragFrom === null || dragFrom === i) return;
                const next = [...notes];
                const [moved] = next.splice(dragFrom, 1);
                next.splice(i, 0, moved);
                write(next);
                setDragFrom(null);
              }}
              /* No tilt on hover: transforming the note moves it out from under
                 the pointer, which flickers hover and steals focus from the
                 textarea mid-word. The glue strip is the drag handle — a
                 `draggable` wrapper stops you typing in the box inside it after
                 the first character, because the browser reads the next
                 keypress-drag as the start of a drag. */
              className={`group/note relative overflow-hidden rounded-sm shadow-md transition-shadow hover:shadow-lg ${tone.face} cursor-default ${
                dragFrom === i ? "opacity-40" : ""
              }`}
            >
              <div
                draggable
                onDragStart={() => setDragFrom(i)}
                onDragEnd={() => setDragFrom(null)}
                title="Drag to reorder"
                className={`h-2.5 w-full cursor-grab active:cursor-grabbing ${tone.edge}`}
              />

              <textarea
                value={note.text}
                onChange={(e) => write(notes.map((n, j) => (j === i ? { ...n, text: e.target.value } : n)))}
                placeholder="Write it down…"
                rows={3}
                className="w-full resize-none bg-transparent px-2 py-1.5 text-[10.5px] font-medium leading-snug text-slate-800 outline-none placeholder:text-slate-500/70 cursor-text"
              />

              <div className="flex items-center gap-1 px-1.5 pb-1.5 opacity-0 transition-opacity group-hover/note:opacity-100 focus-within:opacity-100">
                {STICKY_COLORS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => write(notes.map((n, j) => (j === i ? { ...n, color: c.key } : n)))}
                    aria-label={`Colour ${c.key}`}
                    className={`h-3 w-3 rounded-full ring-1 ring-black/15 cursor-pointer ${c.edge} ${
                      note.color === c.key ? "ring-2 ring-slate-700/60" : ""
                    }`}
                  />
                ))}
                <button
                  type="button"
                  onClick={() => write(notes.filter((_, j) => j !== i))}
                  aria-label="Remove note"
                  className="ml-auto text-slate-600/70 hover:text-rose-700 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          );
        })}

        <button
          type="button"
          onClick={add}
          className="grid min-h-[92px] place-items-center rounded-sm border-2 border-dashed border-slate-300 text-slate-400 transition-colors hover:border-amber-400 hover:text-amber-600 dark:border-dark-border2 dark:text-dark-text3 cursor-pointer"
        >
          <span className="text-center">
            <Plus className="mx-auto h-4 w-4" />
            <span className="mt-0.5 block text-[9px] font-semibold">New note</span>
          </span>
        </button>
      </div>

      {notes.length > 1 && (
        <p className="text-[9px] text-slate-400 dark:text-dark-text3">Drag a note onto another to reorder.</p>
      )}
    </div>
  );
}

/* ── 18 · Activity (hourly / daily / weekly) ─────────────────────────────── */

/* The period switch the other dashboards carry, as a panel tool. Each bucket
   gets its own window — 24 hours, a fortnight, two months — because "last 24
   weeks" is not a thing anyone asked to see. */
export const ACTIVITY_BUCKETS = [
  { value: "hour", label: "Hourly" },
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
];

export const ACTIVITY_FIELDS = [
  { value: "created_at", label: "When it was created" },
  { value: "due_date", label: "When it is due" },
  { value: "start_date", label: "When it starts" },
  { value: "end_date", label: "When it ends" },
];

const BUCKET_SHAPE: Record<string, { slots: number; note: string }> = {
  hour: { slots: 24, note: "last 24 hours" },
  day: { slots: 14, note: "last 14 days" },
  week: { slots: 8, note: "last 8 weeks" },
};

/** Start of the slot containing `d`, in LOCAL time.
 *
 *  Slot edges used to be found with `Math.floor(now / ms) * ms`, which aligns to
 *  the epoch and therefore to UTC. Anywhere east or west of it the bars then
 *  covered the wrong window while the labels named the right one: at +05:30 a
 *  "day" ran 05:30 to 05:30, so a task created at 2am was counted under
 *  yesterday, and "w/c" weeks began on a Thursday because 1 Jan 1970 was one.
 *  Building the edges from a local Date puts each bar where its label says. */
function slotStart(d: Date, bucket: string): Date {
  const x = new Date(d);
  x.setMinutes(0, 0, 0);
  if (bucket === "hour") return x;
  x.setHours(0, 0, 0, 0);
  if (bucket === "day") return x;
  /* Monday-first, matching the calendar widget and the rest of the product.
     getDay() is Sunday-first, so shift by six and wrap. */
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

/** `n` slots after `d`, in local time. Calendar arithmetic rather than adding
    milliseconds, so a day that is 23 or 25 hours long across a DST change is
    still one day. */
function addSlots(d: Date, bucket: string, n: number): Date {
  const x = new Date(d);
  if (bucket === "hour") x.setHours(x.getHours() + n);
  else if (bucket === "day") x.setDate(x.getDate() + n);
  else x.setDate(x.getDate() + n * 7);
  return x;
}

export function ActivityBody({ settings, data }: WidgetBodyProps) {
  const bucket = (settings.bucket as string) || "day";
  const field = (settings.field as keyof PipelineItem) || "created_at";
  const shape = BUCKET_SHAPE[bucket] ?? BUCKET_SHAPE.day;

  const { series, total } = useMemo(() => {
    /* One more edge than there are slots: slot i runs edges[i] to edges[i + 1],
       and the last edge closes the current slot. */
    const first = addSlots(slotStart(new Date(), bucket), bucket, -(shape.slots - 1));
    const edges: number[] = [];
    for (let i = 0; i <= shape.slots; i++) edges.push(+addSlots(first, bucket, i));

    const counts = new Array<number>(shape.slots).fill(0);
    let seen = 0;

    for (const it of data.items) {
      const raw = it[field];
      if (typeof raw !== "string" || !raw) continue;
      /* A bare YYYY-MM-DD parses as UTC midnight; read it as local so a task
         due today does not land in yesterday's bar. */
      const t = Date.parse(raw.length <= 10 ? `${raw}T00:00:00` : raw);
      if (Number.isNaN(t) || t < edges[0] || t >= edges[shape.slots]) continue;

      /* Walked rather than divided: slots are not all the same length once a
         DST change lands inside the window. At most 24 steps. */
      let i = shape.slots - 1;
      while (i > 0 && t < edges[i]) i--;
      counts[i] += 1;
      seen += 1;
    }

    return {
      total: seen,
      series: counts.map((value, i) => {
        const at = new Date(edges[i]);
        return {
          name:
            bucket === "hour" ? `${String(at.getHours()).padStart(2, "0")}:00`
            : bucket === "day" ? `${at.getDate()}/${at.getMonth() + 1}`
            : `w/c ${at.getDate()}/${at.getMonth() + 1}`,
          value,
        };
      }),
    };
  }, [data.items, field, bucket, shape]);

  const peak = Math.max(...series.map((s) => s.value), 0);

  return (
    <div className="space-y-2">
      <div className="h-[104px]">
        {total === 0 ? (
          <Empty icon={Activity}>Nothing falls in the {shape.note}.</Empty>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
              <XAxis dataKey="name" tick={{ fontSize: 8, fill: "currentColor" }} interval="preserveStartEnd" axisLine={false} tickLine={false} />
              <Tooltip content={<ChartTip />} cursor={{ fill: "rgb(99 102 241 / .12)" }} />
              <Bar dataKey="value" radius={[3, 3, 0, 0]}>
                {series.map((s, i) => (
                  <Cell key={i} fill={s.value === peak && peak > 0 ? "#6366f1" : "#a5b4fc"} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="flex items-center gap-1.5 text-[9.5px] text-slate-500 dark:text-dark-text3">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
        <span className="tabular-nums">{total}</span> task{total === 1 ? "" : "s"} · {shape.note}
        <span className="ml-auto shrink-0 font-mono text-[9px] opacity-80">{String(field)}</span>
      </div>
    </div>
  );
}
/* ── 15 · Calendar ───────────────────────────────────────────────────────── */

export function AnalyticsActivityBody(props: WidgetBodyProps) {
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Analytics</p>
        <ChartBody {...props} />
      </section>
      <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-dark-border2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Activity</p>
        <ActivityBody {...props} />
      </section>
    </div>
  );
}

export function CombinedNotesBody(props: WidgetBodyProps) {
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">To do</p>
        <TodoBody {...props} />
      </section>
      <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-dark-border2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Notes</p>
        <NotesBody {...props} />
      </section>
      <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-dark-border2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Sticky notes</p>
        <StickyNotesBody {...props} />
      </section>
    </div>
  );
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Notes are keyed by ISO date, so they survive month paging and reordering. */
const noteMap = (value: unknown): Record<string, string> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};

export type NoteItem = {
  id: string;
  text: string;
  createdAt: string;
  authorId?: string;
  isHidden?: boolean;
};
type UserNotes = Record<string, Record<string, NoteItem[]>>;

/** Who is looking, for partitioning notes.
 *
 *  `tdo_user` is how the rest of the app reads the signed-in user (Layout,
 *  the work-order panels), so this follows it rather than inventing a second
 *  source of truth. Falling back to a constant keeps a signed-out or
 *  half-loaded session readable instead of throwing; it just means those notes
 *  live under one shared key. */
function currentUserKey(): string {
  try {
    const raw = localStorage.getItem("tdo_user");
    if (!raw) return "default_user";
    const u = JSON.parse(raw) as { id?: unknown; email?: unknown };
    return String(u?.id ?? u?.email ?? "default_user");
  } catch {
    return "default_user";
  }
}

const isNoteItem = (v: unknown) =>
  !!v && typeof v === "object" && typeof (v as NoteItem).text === "string";

/** Every user's notes, coerced.
 *
 *  Partitioning is per user so two people sharing a browser do not read each
 *  other's notes. Worth being plain about what this is: the server already
 *  stores preferences per user, and this keeps them apart in the one blob that
 *  reaches the client — it is a separation of what each account SEES, not a
 *  secret. Anything truly private belongs in its own table behind auth. */
function readUserNotes(value: unknown): UserNotes {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: UserNotes = {};
  for (const [userId, byDate] of Object.entries(value as Record<string, unknown>)) {
    if (!byDate || typeof byDate !== "object") continue;
    const dates: Record<string, NoteItem[]> = {};
    for (const [date, list] of Object.entries(byDate as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      dates[date] = list.filter(isNoteItem).map((raw, i) => {
        const n = raw as NoteItem;
        return {
          id: typeof n.id === "string" && n.id ? n.id : `n-${date}-${i}`,
          text: String(n.text),
          createdAt: typeof n.createdAt === "string" ? n.createdAt : "",
          authorId: typeof n.authorId === "string" ? n.authorId : userId,
          isHidden: Boolean(n.isHidden),
        };
      });
    }
    out[userId] = dates;
  }
  return out;
}

/** Carry a pre-partition note across.
 *
 *  The widget used to hold one flat string per date with no idea who wrote it.
 *  Those notes are attributed to whoever opens the calendar next, which is the
 *  only guess available — the alternative is dropping them, and losing somebody's
 *  writing is worse than filing it under the wrong name. Runs once: the legacy
 *  key is cleared in the same write. */
function migrateLegacyNotes(legacy: Record<string, string>, userId: string, into: UserNotes): UserNotes {
  const dates = { ...(into[userId] ?? {}) };
  for (const [date, text] of Object.entries(legacy)) {
    if (!text || !text.trim()) continue;
    const existing = dates[date] ?? [];
    if (existing.some((n) => n.text === text)) continue;
    dates[date] = [...existing, { id: `n-legacy-${date}`, text, createdAt: "", authorId: userId, isHidden: false }];
  }
  return { ...into, [userId]: dates };
}

const noteStamp = (iso8601: string) => {
  if (!iso8601) return "";
  const d = new Date(iso8601);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

export function CalendarBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const today = iso(new Date());
  const selected = (settings.selected as string) || today;
  const [y, m] = (settings.month as string || selected).split("-").map(Number);
  const cursor = new Date(y, (m || 1) - 1, 1);

  const [draft, setDraft] = useState("");
  const [hovered, setHovered] = useState<string | null>(null);

  /* Resolved per render rather than held in state: switching accounts replaces
     the stored user without remounting this widget, and a cached id would keep
     showing the previous person's notes until something else re-rendered. */
  const userId = currentUserKey();
  const allNotes = readUserNotes(settings.userNotes);
  const legacy = noteMap(settings.notes);
  const myNotes = allNotes[userId] ?? {};

  /* Monday-first grid: getDay() is Sunday-first, so shift by six and wrap. */
  const lead = (cursor.getDay() + 6) % 7;
  const days = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();

  /* The tasks themselves, not a count — the popover needs every field it shows,
     and `.length` gives the count the dots and the header were using. */
  const dueTasksByDate = useMemo(() => {
    const map = new Map<string, PipelineItem[]>();
    for (const it of data.items) {
      const d = it.due_date?.slice(0, 10);
      if (!d) continue;
      const list = map.get(d);
      if (list) list.push(it);
      else map.set(d, [it]);
    }
    return map;
  }, [data.items]);

  const shift = (by: number) => {
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + by, 1);
    onSettingsChange({ month: iso(next).slice(0, 7) + "-01" });
  };

  const dueToday = dueTasksByDate.get(selected) ?? [];
  const due = dueToday.length;

  /* Every write starts from the migrated map, not from `myNotes`.
     Two things go wrong otherwise, and both lose writing: deleting a legacy
     note filters a list that never contained it, so it comes straight back;
     and a write made on one date would clear the legacy key while the legacy
     notes on every OTHER date were still only in that key. Migrating the whole
     lot on the first write makes both impossible. */
  const hasLegacy = Object.keys(legacy).length > 0;
  const baseNotes: Record<string, NoteItem[]> = hasLegacy
    ? migrateLegacyNotes(legacy, userId, allNotes)[userId] ?? {}
    : myNotes;

  const writeNotes = (dates: Record<string, NoteItem[]>) =>
    onSettingsChange({
      userNotes: { ...allNotes, [userId]: dates },
      /* Cleared in the same write that carried the legacy notes across, so the
         migration cannot run twice and resurrect a deleted note. */
      ...(hasLegacy ? { notes: {} } : {}),
    });

  const addNote = () => {
    const text = draft.trim();
    if (!text) return;
    writeNotes({
      ...baseNotes,
      [selected]: [
        ...(baseNotes[selected] ?? []),
        {
          id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          text,
          createdAt: new Date().toISOString(),
          authorId: userId,
          isHidden: false,
        },
      ],
    });
    setDraft("");
  };

  const toggleNoteMask = (noteId: string) => {
    const currentList = baseNotes[selected] ?? [];
    const target = currentList.find((n) => n.id === noteId);
    if (!target) return;
    const isAuthor = !target.authorId || target.authorId === userId;
    if (!isAuthor) return;

    writeNotes({
      ...baseNotes,
      [selected]: currentList.map((n) => (n.id === noteId ? { ...n, isHidden: !n.isHidden } : n)),
    });
  };

  const removeNote = (id: string) => {
    const currentList = baseNotes[selected] ?? [];
    const target = currentList.find((n) => n.id === id);
    if (target && target.authorId && target.authorId !== userId) return;
    writeNotes({ ...baseNotes, [selected]: currentList.filter((n) => n.id !== id) });
  };

  /* Legacy notes are folded in for display straight away, so nothing looks lost
     before the first write commits the migration. */
  const displayNotes: NoteItem[] = baseNotes[selected] ?? [];

  return (
    /* Capped and centred: the same widget sits in a 340px panel and in a
       1000px popup tab, and a seven-column grid left to fill the popup gave
       140px-wide cells 24px tall. */
    <div className="mx-auto max-w-[360px] space-y-2">
      <div className="flex items-center gap-1.5">
        <button onClick={() => shift(-1)} aria-label="Previous month"
                className="grid h-6 w-6 place-items-center rounded-md border border-slate-200 text-slate-500 transition-colors hover:border-indigo-500 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent">
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <span className="flex-1 text-center text-[11px] font-bold text-slate-800 dark:text-dark-text">
          {MONTHS[cursor.getMonth()]} {cursor.getFullYear()}
        </span>
        <button onClick={() => shift(1)} aria-label="Next month"
                className="grid h-6 w-6 place-items-center rounded-md border border-slate-200 text-slate-500 transition-colors hover:border-indigo-500 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent">
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <span key={i} className="text-[8.5px] font-bold uppercase text-slate-400 dark:text-dark-text3">{d}</span>
        ))}
        {Array.from({ length: lead }, (_, i) => <span key={`p${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const date = iso(new Date(cursor.getFullYear(), cursor.getMonth(), i + 1));
          const isSel = date === selected;
          const cellDue = dueTasksByDate.get(date) ?? [];
          const hasNote = (myNotes[date]?.length ?? 0) > 0 || Boolean(legacy[date]?.trim());
          return (
            <div
              key={date}
              className="relative"
              onMouseEnter={() => cellDue.length && setHovered(date)}
              onMouseLeave={() => setHovered((h) => (h === date ? null : h))}
            >
              <button
                onClick={() => onSettingsChange({ selected: date })}
                aria-pressed={isSel}
                className={`relative grid aspect-square w-full place-items-center rounded-md text-[10px] font-semibold tabular-nums transition-colors ${
                  isSel
                    ? "bg-indigo-600 text-white dark:bg-dark-accent"
                    : date === today
                    ? "text-indigo-600 ring-1 ring-inset ring-indigo-400/60 dark:text-dark-accent"
                    : "text-slate-600 hover:bg-slate-100 dark:text-dark-text2 dark:hover:bg-dark-bg3"
                }`}
              >
                {i + 1}
                {(hasNote || cellDue.length > 0) && (
                  <span
                    className={`absolute bottom-0.5 h-1 w-1 rounded-full ${
                      isSel ? "bg-white/80" : hasNote ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                )}
              </button>

              {/* Hover preview. Positioned over the grid rather than inside the
                  cell, which is ~34px wide and would clip it away. */}
              {hovered === date && cellDue.length > 0 && (
                <div className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1 w-[210px] -translate-x-1/2 rounded-lg border border-slate-200 bg-white p-2 text-left shadow-xl dark:border-dark-border2 dark:bg-dark-bg2">
                  <p className="mb-1 text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-dark-text3">
                    {cellDue.length} due · {date}
                  </p>
                  <ul className="space-y-1">
                    {cellDue.slice(0, 4).map((t) => (
                      <li key={t.id} className="flex items-center gap-1.5">
                        <span className="shrink-0 font-mono text-[9px] font-bold text-indigo-600 dark:text-dark-accent">
                          T-{String(t.sheet_row_id || t.id).padStart(3, "0")}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[9.5px] text-slate-700 dark:text-dark-text2">
                          {t.image_label || `Task ${t.id}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {cellDue.length > 4 && (
                    <p className="mt-1 text-[9px] font-semibold text-slate-400 dark:text-dark-text3">
                      +{cellDue.length - 4} more
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Notes for the selected day, this account's only ─────────────── */}
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-dark-text3">
            Notes · {selected}
          </span>
          {displayNotes.length > 0 && (
            <span className="text-[9px] font-semibold tabular-nums text-slate-400 dark:text-dark-text3">
              {displayNotes.length}
            </span>
          )}
        </div>

        {displayNotes.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 py-3 text-center text-[9.5px] italic text-slate-400 dark:border-dark-border2 dark:text-dark-text3">
            No notes for {selected}. Type below to add…
          </p>
        ) : (
          <ul className="space-y-1">
            {displayNotes.map((n) => {
              /* The calendar only ever reads this account's own partition, so
                 today every note here is this user's and `isAuthor` is always
                 true. The check stays because the alternative is a masked note
                 rendering as readable text the moment notes are ever shared —
                 but do not read it as cross-account privacy. That comes from
                 the partition above; the eye only hides a note from whoever is
                 looking over your shoulder. */
              const isAuthor = !n.authorId || n.authorId === userId;
              const isMasked = Boolean(n.isHidden);

              return (
                <li
                  key={n.id}
                  className="group/note flex items-start gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 transition-colors dark:border-dark-border2 dark:bg-dark-bg3"
                >
                  <div className="min-w-0 flex-1">
                    {isMasked ? (
                      isAuthor ? (
                        <div className="space-y-0.5">
                          <p className="select-none text-[10.5px] leading-relaxed text-slate-400 opacity-60 filter blur-[3.5px] dark:text-dark-text3">
                            {n.text}
                          </p>
                          <span className="inline-flex items-center gap-1 text-[8.5px] font-bold text-amber-600 dark:text-amber-400">
                            🔒 Hidden · Click eye to reveal
                          </span>
                        </div>
                      ) : (
                        <p className="select-none text-[10px] italic text-slate-400 dark:text-dark-text3">
                          🔒 Private note (hidden by author)
                        </p>
                      )
                    ) : (
                      <p className="whitespace-pre-wrap break-words text-[10.5px] leading-relaxed text-slate-700 dark:text-dark-text2">
                        {n.text}
                      </p>
                    )}
                    {noteStamp(n.createdAt) && (
                      <p className="mt-0.5 text-[8.5px] font-semibold text-slate-400 dark:text-dark-text3">
                        {noteStamp(n.createdAt)}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/note:opacity-100">
                    {isAuthor && (
                      <button
                        type="button"
                        onClick={() => toggleNoteMask(n.id)}
                        title={isMasked ? "Reveal note content" : "Hide/Mask note content"}
                        aria-label={isMasked ? "Reveal note" : "Hide note"}
                        className="grid h-5 w-5 place-items-center rounded text-slate-400 transition-colors hover:bg-slate-100 hover:text-indigo-600 dark:text-dark-text3 dark:hover:bg-dark-bg2 dark:hover:text-dark-accent cursor-pointer"
                      >
                        {isMasked ? <EyeOff className="h-3 w-3 text-amber-500 dark:text-amber-400" /> : <Eye className="h-3 w-3" />}
                      </button>
                    )}
                    {isAuthor && (
                      <button
                        type="button"
                        onClick={() => removeNote(n.id)}
                        title="Delete note"
                        aria-label="Delete note"
                        className="grid h-5 w-5 place-items-center rounded text-slate-300 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:text-dark-text3 dark:hover:bg-dark-bg2 dark:hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex gap-1.5">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addNote()}
            placeholder={`Add a note for ${selected}…`}
            aria-label={`New note for ${selected}`}
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10.5px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2/70 dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
          />
          <button
            onClick={addNote}
            disabled={!draft.trim()}
            aria-label="Add note"
            className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md bg-indigo-600 text-white disabled:opacity-40 dark:bg-dark-accent"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* ── What is actually due that day ──────────────────────────────── */}
      {due > 0 ? (
        <div className="space-y-1">
          <span className="text-[9px] font-black uppercase tracking-wider text-amber-600 dark:text-amber-300">
            📌 {due} task{due === 1 ? "" : "s"} due on {selected}
          </span>
          <ul className="max-h-[260px] space-y-1.5 overflow-y-auto pr-0.5">
            {dueToday.map((t) => {
              const status = getEffectiveStatus(t);
              const priority = getPriority(t);
              const owner = t.assigned_user?.trim();
              return (
                <li
                  key={t.id}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 dark:border-dark-border2 dark:bg-dark-bg3"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 font-mono text-[9px] font-black text-indigo-600 dark:text-dark-accent">
                      T-{String(t.sheet_row_id || t.id).padStart(3, "0")}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[10px] font-bold text-slate-800 dark:text-dark-text" title={t.image_label || ""}>
                      {t.image_label || `Task ${t.id}`}
                    </span>
                    {t.style && (
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[8.5px] font-bold text-slate-600 dark:bg-dark-bg2 dark:text-dark-text2">
                        {t.style}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {/* Same pill colours the board uses, so a status reads the
                        same here as it does on the sheet. Both halves of each
                        pair are explicit, which is why they hold up in either
                        theme without a dark: variant. */}
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[8.5px] font-bold"
                      style={{ background: STATUS_CONFIG[status].bg, color: STATUS_CONFIG[status].fg }}
                    >
                      {status}
                    </span>
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[8.5px] font-bold"
                      style={{ background: PRIORITY_CONFIG[priority].bg, color: PRIORITY_CONFIG[priority].fg }}
                    >
                      {priority}
                    </span>
                    <span className="ml-auto inline-flex items-center gap-1 text-[9px] font-semibold text-slate-500 dark:text-dark-text3">
                      <span className="grid h-4 w-4 place-items-center rounded-full bg-violet-500/15 text-[8px] font-black text-violet-700 dark:text-violet-300">
                        {owner ? owner.slice(0, 2).toUpperCase() : "—"}
                      </span>
                      {owner || "Unassigned"}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p className="text-[9.5px] text-slate-500 dark:text-dark-text3">Nothing due on this day.</p>
      )}
    </div>
  );
}

/* ── 16 · Checklist ──────────────────────────────────────────────────────── */

type Todo = { text: string; done: boolean };

const isTodo = (v: unknown) => !!v && typeof v === "object" && typeof (v as Todo).text === "string";

export function TodoBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const rows = arrayOf<Todo>(settings.rows, [], isTodo);
  const [draft, setDraft] = useState("");
  const done = rows.filter((r) => r.done).length;

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    onSettingsChange({ rows: [...rows, { text, done: false }] });
    setDraft("");
  };

  return (
    <div className="space-y-2">
      {rows.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-dark-bg3">
            <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-500"
                 style={{ width: `${(done / rows.length) * 100}%` }} />
          </div>
          <span className="shrink-0 text-[9.5px] font-semibold tabular-nums text-slate-500 dark:text-dark-text3">
            {done}/{rows.length}
          </span>
        </div>
      )}

      <div className="space-y-1">
        {rows.map((r, i) => (
          <div key={i} className="group/row flex items-center gap-2">
            <input
              type="checkbox"
              checked={r.done}
              onChange={() => onSettingsChange({ rows: rows.map((x, j) => (j === i ? { ...x, done: !x.done } : x)) })}
              className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
            />
            <span className={`min-w-0 flex-1 truncate text-[10.5px] ${
              r.done ? "text-slate-400 line-through dark:text-dark-text3" : "text-slate-700 dark:text-dark-text2"
            }`}>
              {r.text}
            </span>
            <button
              onClick={() => onSettingsChange({ rows: rows.filter((_, j) => j !== i) })}
              aria-label={`Remove ${r.text}`}
              className="shrink-0 text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover/row:opacity-100 dark:text-dark-text3"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>

      <div className="flex gap-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="Add an item…"
          aria-label="New checklist item"
          className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10.5px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2/70 dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
        />
        <button onClick={add} disabled={!draft.trim()} aria-label="Add item"
                className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md bg-indigo-600 text-white disabled:opacity-40 dark:bg-dark-accent">
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/* ── Checklist (day-by-day schedules) ────────────────────────────────────────
   Two schedules, not two views of one: a Monday-to-Friday process list and a
   Monday-to-Sunday one are different pieces of work, so `schedules` keys them
   apart and switching tabs never rewrites the other's items.

   Items carry their own `id` rather than being addressed by index — a tick and
   a delete can land in the same render, and index-addressing ticks the wrong
   row when the list shifts underneath. The To Do widget above still uses
   indexes; its rows predate this, and changing their shape would drop what
   people already have saved. */

export type ScheduleItem = {
  id: string;
  text: string;
  done: boolean;
  /* Matrix columns. Held per day-copy but edited per row, so every copy of a
     routine item carries the same owner / frequency / completed date. */
  owner?: string;
  frequency?: string;
  completedDate?: string;
  /** Part of the daily routine: the same id exists on every day of this tab.
      `done` deliberately stays per-day — ticking Monday must not tick Tuesday. */
  repeat?: boolean;
};
type ScheduleData = Record<string, ScheduleItem[]>;

const SCHEDULE_TABS = [
  { key: "mon_fri", label: "Monday to Friday", days: ["Mon", "Tue", "Wed", "Thu", "Fri"] },
  { key: "mon_sun", label: "Monday to Sunday", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] },
] as const;

/* The house header pill: same shape the Missing tab and Designer overview use. */
const CHECKLIST_TH_PILL =
  "inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:border-dark-border2 dark:bg-dark-bg2 dark:text-dark-text3";

/* Same vocabulary as the SOP Activity tab, so a checklist row and an SOP row
   mean the same thing by "Daily". */
const CHECKLIST_FREQUENCIES = ["Daily", "Weekly", "As Needed", "Monthly"] as const;

/** Mon-first dates for the current or previous week, matching SopPage. */
function weekDates(days: readonly string[], week: "this" | "past") {
  const today = new Date();
  const monday = new Date(today);
  const dayIndex = today.getDay();
  monday.setDate(today.getDate() + (dayIndex === 0 ? -6 : 1 - dayIndex) + (week === "past" ? -7 : 0));
  return days.map((d, i) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + i);
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return {
      key: d,
      dateLabel: date.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      dateValue: value,
      isToday: value === `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`,
    };
  });
}

const DAY_FULL: Record<string, string> = {
  Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday",
  Fri: "Friday", Sat: "Saturday", Sun: "Sunday",
};

const isScheduleItem = (v: unknown) =>
  !!v && typeof v === "object" && typeof (v as ScheduleItem).text === "string";

/** A stored schedule can predate this code or have been hand-edited, so every
    day is coerced to a list and anything unrecognised is dropped rather than
    trusted. */
function readSchedule(value: unknown): ScheduleData {
  if (!value || typeof value !== "object") return {};
  const out: ScheduleData = {};
  for (const [day, items] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(items)) continue;
    out[day] = items.filter(isScheduleItem).map((raw, i) => {
      const item = raw as ScheduleItem;
      return {
        id: typeof item.id === "string" && item.id ? item.id : `si-${day}-${i}`,
        text: String(item.text),
        done: Boolean(item.done),
        repeat: Boolean(item.repeat),
        owner: typeof item.owner === "string" ? item.owner : "",
        frequency: typeof item.frequency === "string" ? item.frequency : "",
        completedDate: typeof item.completedDate === "string" ? item.completedDate : "",
      };
    });
  }
  return out;
}

/* Owner and Completed read as pills and only become inputs when clicked, so a
   narrow panel shows values rather than a row of empty native controls. Same
   idea as the Order journey cards. */
function ChecklistOwnerCell({ value, label, onSave }: { value: string; label: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <input
        autoFocus
        defaultValue={value}
        onBlur={(e) => { if (e.target.value !== value) onSave(e.target.value.trim()); setEditing(false); }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEditing(false); }}
        placeholder="Name\u2026"
        aria-label={`Owner for ${label}`}
        className="w-full rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-dark-border2 dark:bg-dark-bg dark:text-dark-text"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title={value ? `Owner: ${value}` : "Assign an owner"}
      aria-label={`Owner for ${label}`}
      className={
        value
          ? "inline-flex max-w-full items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-700 transition-colors hover:border-indigo-300 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2"
          : "inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-slate-400 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3"
      }
    >
      <User className="h-2.5 w-2.5 shrink-0" />
      <span className="truncate">{value || "Unassigned"}</span>
    </button>
  );
}

function ChecklistDateCell({ value, label, onSave }: { value: string; label: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <input
        autoFocus
        type="date"
        value={value}
        onChange={(e) => onSave(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") setEditing(false); }}
        aria-label={`Completed date for ${label}`}
        className="w-full rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-800 focus:border-indigo-500 focus:outline-none dark:border-dark-border2 dark:bg-dark-bg dark:text-dark-text"
      />
    );
  }
  const when = shortDate(value);
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title={when ? `Completed ${when}` : "Set the completed date"}
      aria-label={`Completed date for ${label}`}
      className={
        when
          ? "inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 transition-colors hover:border-emerald-400 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300"
          : "inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-slate-400 transition-colors hover:border-indigo-300 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3"
      }
    >
      <CalendarDays className="h-2.5 w-2.5 shrink-0" />
      {when || "Set date"}
    </button>
  );
}

export function ScheduleChecklistBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const [draft, setDraft] = useState("");

  const tab = SCHEDULE_TABS.find((t) => t.key === settings.activeTab) ?? SCHEDULE_TABS[0];
  const stored = (settings.schedules ?? {}) as Record<string, unknown>;
  const schedule = readSchedule(stored[tab.key]);

  /* Mon–Sun's Saturday is not a day Mon–Fri has, so a selection carried over
     from the other tab is pulled back to a day this one actually shows. */
  const rawDay = (settings.selectedDay as string) || "Mon";
  const day = (tab.days as readonly string[]).includes(rawDay) ? rawDay : tab.days[0];

  const items = schedule[day] ?? [];
  const dayDone = items.filter((i) => i.done).length;
  const pct = items.length ? Math.round((dayDone / items.length) * 100) : 0;

  const weekTotals = tab.days.reduce(
    (acc, d) => {
      const list = schedule[d] ?? [];
      acc.total += list.length;
      acc.done += list.filter((i) => i.done).length;
      return acc;
    },
    { total: 0, done: 0 },
  );

  /* Only ever writes the active schedule back, so the other tab's items ride
     through untouched. */
  const writeDay = (next: ScheduleItem[]) =>
    onSettingsChange({ schedules: { ...stored, [tab.key]: { ...schedule, [day]: next } } });

  const writeSchedule = (next: ScheduleData) =>
    onSettingsChange({ schedules: { ...stored, [tab.key]: next } });

  /* ── Week matrix ──────────────────────────────────────────────────────
     The matrix is a second view of the SAME items, never a parallel store:
     a tick in a day column is the same `done` flag the list view shows, so
     the two can never disagree. Rows are keyed by text because one routine
     item exists once per day. */
  /* The week at a glance is what people open this for; the day list is the
     drill-in. Only an explicit choice of "list" switches away. */
  const view = settings.view === "list" ? "list" : "matrix";
  const week = settings.week === "past" ? "past" : "this";
  const freqFilter = (settings.freqFilter as string) || "All";
  const received = (settings.received ?? {}) as Record<string, number>;
  const days = weekDates(tab.days, week);

  const rowKey = (text: string) => text.trim().toLowerCase();
  const rows = (() => {
    const out = new Map<string, { text: string; byDay: Record<string, ScheduleItem> }>();
    for (const d of tab.days) {
      for (const it of schedule[d] ?? []) {
        const k = rowKey(it.text);
        if (!out.has(k)) out.set(k, { text: it.text, byDay: {} });
        out.get(k)!.byDay[d] = it;
      }
    }
    return [...out.entries()].map(([key, r]) => {
      const any = Object.values(r.byDay)[0];
      return {
        key,
        text: r.text,
        byDay: r.byDay,
        owner: Object.values(r.byDay).find((x) => x.owner)?.owner ?? "",
        frequency: Object.values(r.byDay).find((x) => x.frequency)?.frequency
          ?? (any?.repeat ? "Daily" : "Weekly"),
        completedDate: Object.values(r.byDay).find((x) => x.completedDate)?.completedDate ?? "",
      };
    });
  })();

  const visibleRows = freqFilter === "All" ? rows : rows.filter((r) => r.frequency === freqFilter);

  /* Ticking a day the task does not exist on creates it there, already done —
     that is the whole point of a matrix over a per-day list. */
  const toggleCell = (row: (typeof rows)[number], dayKey: string) => {
    const existing = row.byDay[dayKey];
    const list = schedule[dayKey] ?? [];
    const next = existing
      ? list.map((x) => (x.id === existing.id ? { ...x, done: !x.done } : x))
      : [...list, {
          id: `si-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          text: row.text,
          done: true,
          owner: row.owner,
          frequency: row.frequency,
          completedDate: row.completedDate,
        }];
    writeSchedule({ ...schedule, [dayKey]: next });
  };

  /* Owner / frequency / completed date belong to the row, so every day-copy
     gets the same value. */
  const setRowField = (row: (typeof rows)[number], patch: Partial<ScheduleItem>) => {
    const next: ScheduleData = { ...schedule };
    for (const d of tab.days) {
      next[d] = (schedule[d] ?? []).map((x) => (rowKey(x.text) === row.key ? { ...x, ...patch } : x));
    }
    writeSchedule(next);
  };

  const removeRow = (row: (typeof rows)[number]) => {
    const next: ScheduleData = { ...schedule };
    for (const d of tab.days) next[d] = (schedule[d] ?? []).filter((x) => rowKey(x.text) !== row.key);
    writeSchedule(next);
  };

  const setReceived = (row: (typeof rows)[number], n: number) =>
    onSettingsChange({ received: { ...received, [`${tab.key}|${row.key}`]: Math.max(0, n) } });

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    writeDay([
      ...items,
      { id: `si-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text, done: false },
    ]);
    setDraft("");
  };

  /* Spread across the week, or pull back to this day again. The copies carry
     the same id, which is what makes un-repeating and deleting-everywhere a
     single filter instead of a text search across days. */
  const toggleRepeat = (item: ScheduleItem) => {
    const next: ScheduleData = { ...schedule };
    for (const d of tab.days) {
      const list = (schedule[d] ?? []).filter((x) => x.id !== item.id);
      if (item.repeat) {
        /* turning it off: keep it only where you clicked, as a plain item */
        next[d] = d === day ? [...list, { ...item, repeat: false }] : list;
      } else {
        /* turning it on: every day gets it, unticked, unless the same text is
           already sitting there from before */
        const dupe = list.some((x) => x.text.trim().toLowerCase() === item.text.trim().toLowerCase());
        next[d] = dupe && d !== day
          ? list
          : [...list, { ...item, repeat: true, done: d === day ? item.done : false }];
      }
    }
    writeSchedule(next);
  };

  /* Everything already on the board, turned into the week's routine in one
     click. Deduped by text, because the same task typed on Mon and Wed is one
     routine item, not two. A day that already has it keeps its own `done`. */
  const routine = (() => {
    const byText = new Map<string, ScheduleItem>();
    for (const d of tab.days) {
      for (const it of schedule[d] ?? []) {
        const key = it.text.trim().toLowerCase();
        if (!byText.has(key)) byText.set(key, it);
      }
    }
    return [...byText.values()];
  })();

  const alreadyDaily = routine.length > 0 && routine.every((it) => it.repeat);

  const repeatEverything = () => {
    const next: ScheduleData = {};
    for (const d of tab.days) {
      const existing = schedule[d] ?? [];
      next[d] = routine.map((it) => {
        const mine = existing.find((x) => x.text.trim().toLowerCase() === it.text.trim().toLowerCase());
        return { ...it, repeat: true, done: mine ? mine.done : false, id: mine?.id ?? it.id };
      });
    }
    writeSchedule(next);
  };

  /* A routine item lives on every day, so removing it from one day only would
     leave six orphans behind. */
  const removeItem = (item: ScheduleItem) => {
    if (!item.repeat) {
      writeDay(items.filter((x) => x.id !== item.id));
      return;
    }
    const next: ScheduleData = {};
    for (const d of tab.days) next[d] = (schedule[d] ?? []).filter((x) => x.id !== item.id);
    writeSchedule({ ...schedule, ...next });
  };

  const chip = (on: boolean) =>
    `rounded-md px-2 py-1 text-[9.5px] font-bold transition-colors ${
      on
        ? "bg-indigo-600 text-white dark:bg-dark-accent"
        : "text-slate-600 hover:bg-white hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg2 dark:hover:text-dark-text"
    }`;

  return (
    <div className="space-y-2.5">
      {/* One toolbar: which schedule on the left, how to see it on the right.
          Two icon buttons instead of a second full-width row of chips. */}
      <div className="flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-dark-border2 dark:bg-dark-bg3">
          {SCHEDULE_TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => onSettingsChange({ activeTab: t.key })}
              aria-pressed={t.key === tab.key}
              title={t.label}
              className={`min-w-0 flex-1 truncate rounded-md px-2 py-1 text-[9.5px] font-bold transition-colors ${
                t.key === tab.key
                  ? "bg-indigo-600 text-white shadow-sm dark:bg-dark-accent"
                  : "text-slate-600 hover:bg-white hover:text-slate-900 dark:text-dark-text3 dark:hover:bg-dark-bg2 dark:hover:text-dark-text"
              }`}
            >
              {t.label.replace("Monday to ", "Mon\u2013")}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-dark-border2 dark:bg-dark-bg3">
          <button
            type="button"
            onClick={() => onSettingsChange({ view: "list" })}
            aria-pressed={view === "list"}
            title="Day list"
            className={`grid h-6 w-6 place-items-center ${chip(view === "list")}`}
          >
            <ListChecks className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => onSettingsChange({ view: "matrix" })}
            aria-pressed={view === "matrix"}
            title="Week matrix"
            className={`grid h-6 w-6 place-items-center ${chip(view === "matrix")}`}
          >
            <Table2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {view === "matrix" ? (
        <>
          {/* Five frequency chips became one select — the panel is 340px wide
              and a filter is not worth two wrapped rows of buttons. */}
          <div className="flex items-center gap-1.5">
            <div className="flex shrink-0 gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-dark-border2 dark:bg-dark-bg3">
              {([["this", "This week"], ["past", "Past week"]] as const).map(([k, lbl]) => (
                <button key={k} type="button" onClick={() => onSettingsChange({ week: k })} title={lbl} className={chip(week === k)}>
                  {k === "this" ? "This" : "Past"}
                </button>
              ))}
            </div>
            <select
              value={freqFilter}
              onChange={(e) => onSettingsChange({ freqFilter: e.target.value })}
              aria-label="Filter by frequency"
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9.5px] font-bold text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2"
            >
              {["All", ...CHECKLIST_FREQUENCIES].map((f) => (
                <option key={f} value={f}>{f === "All" ? "All frequencies" : f}</option>
              ))}
            </select>
            <span className="shrink-0 text-[9px] font-bold tabular-nums text-slate-400 dark:text-dark-text3">
              {visibleRows.length}
            </span>
          </div>

          {visibleRows.length === 0 ? (
            <p className="py-4 text-center text-[10px] italic text-slate-400 dark:text-dark-text3">
              {rows.length ? `Nothing set to ${freqFilter}.` : "Add an item in Day list first."}
            </p>
          ) : (
            /* The panel is narrow, so the table scrolls sideways rather than
               squeezing seven day columns into 340px. */
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-dark-border2">
              <ColorableTable id="widgets-1"><table className="w-full min-w-[620px] text-left text-[10px]">
                <thead className="bg-slate-50 dark:bg-dark-bg3">
                  <tr>
                    {([["Task", "sticky left-0 z-10 bg-slate-50 dark:bg-dark-bg3 min-w-[130px]"],
                       ["Owner", "min-w-[92px]"],
                       ["Frequency", "min-w-[96px]"],
                       ["Completed", "min-w-[104px]"]] as const).map(([label, extra]) => (
                      <th key={label} className={`px-2 py-2 text-left ${extra}`}>
                        <span className={CHECKLIST_TH_PILL}>{label}</span>
                      </th>
                    ))}
                    {days.map((d) => (
                      <th key={d.key} className="px-1 py-2 text-center">
                        {/* Day and date read as one pill, and today is marked so
                            you can find the current column at a glance. */}
                        <span
                          className={`inline-flex flex-col items-center rounded-lg border px-1.5 py-1 leading-tight ${
                            d.isToday
                              ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-200"
                              : "border-slate-200 bg-white text-slate-500 dark:border-dark-border2 dark:bg-dark-bg2 dark:text-dark-text3"
                          }`}
                        >
                          <span className="text-[9px] font-black uppercase tracking-wider">{d.key}</span>
                          <span className="text-[8.5px] font-bold tabular-nums opacity-80">{d.dateLabel}</span>
                        </span>
                      </th>
                    ))}
                    <th className="w-6 px-1 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => {
                    const doneCount = Object.values(row.byDay).filter((x) => x.done).length;
                    const asNeeded = row.frequency === "As Needed";
                    const got = received[`${tab.key}|${row.key}`] ?? 0;
                    return (
                      <tr key={row.key} className="border-t border-slate-100 align-middle dark:border-dark-border2/60">
                        <td className="sticky left-0 z-10 bg-white px-2 py-1.5 dark:bg-dark-bg2">
                          <div className="truncate font-bold text-slate-800 dark:text-dark-text" title={row.text}>{row.text}</div>
                          <div className="text-[9px] text-slate-400 dark:text-dark-text3">
                            {doneCount}/{Object.keys(row.byDay).length} done
                          </div>
                        </td>
                        <td className="px-2 py-1.5">
                          <ChecklistOwnerCell
                            value={row.owner}
                            label={row.text}
                            onSave={(v) => setRowField(row, { owner: v })}
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <select
                            value={row.frequency}
                            onChange={(e) => setRowField(row, { frequency: e.target.value })}
                            aria-label={`Frequency for ${row.text}`}
                            className="w-full rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700 focus:border-indigo-500 focus:outline-none dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
                          >
                            {CHECKLIST_FREQUENCIES.map((f) => <option key={f} value={f}>{f}</option>)}
                          </select>
                        </td>
                        <td className="px-2 py-1.5">
                          <ChecklistDateCell
                            value={row.completedDate}
                            label={row.text}
                            onSave={(v) => setRowField(row, { completedDate: v })}
                          />
                        </td>
                        {asNeeded ? (
                          /* Not a weekday thing — count what arrived against
                             what got done, like the SOP event counter. */
                          <td colSpan={days.length} className="px-2 py-1.5">
                            <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-dark-border2 dark:bg-dark-bg3/60">
                              <button type="button" onClick={() => setReceived(row, got - 1)} aria-label="One fewer received" className="px-1 font-bold text-slate-400 hover:text-indigo-600 dark:text-dark-text3">−</button>
                              <span className="text-[10px] font-bold text-slate-700 dark:text-dark-text2">{got} received</span>
                              <button type="button" onClick={() => setReceived(row, got + 1)} aria-label="One more received" className="px-1 font-bold text-slate-400 hover:text-indigo-600 dark:text-dark-text3">+</button>
                              <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">{doneCount} done</span>
                              <span className="text-[9px] text-slate-400 dark:text-dark-text3">{Math.max(0, got - doneCount)} pending</span>
                            </div>
                          </td>
                        ) : (
                          days.map((d) => {
                            const item = row.byDay[d.key];
                            return (
                              <td key={d.key} className="px-1 py-1.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={!!item?.done}
                                  onChange={() => toggleCell(row, d.key)}
                                  title={item ? `${row.text} — ${d.key} ${d.dateLabel}` : `Add "${row.text}" to ${d.key}`}
                                  aria-label={`${row.text} on ${d.key}`}
                                  className={`h-3.5 w-3.5 accent-emerald-500 ${item ? "" : "opacity-40"}`}
                                />
                              </td>
                            );
                          })
                        )}
                        <td className="px-1 py-1.5">
                          <button
                            type="button"
                            onClick={() => removeRow(row)}
                            title="Remove from every day"
                            aria-label={`Remove ${row.text}`}
                            className="text-slate-300 transition-colors hover:text-rose-500 dark:text-dark-text3"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table></ColorableTable>
            </div>
          )}
        </>
      ) : (
      <>
      {/* Days, each showing what is still open on it */}
      <div className="flex flex-wrap items-center gap-1">
        {tab.days.map((d) => {
          const list = schedule[d] ?? [];
          const pending = list.filter((i) => !i.done).length;
          const active = d === day;
          return (
            <button
              key={d}
              onClick={() => onSettingsChange({ selectedDay: d })}
              aria-pressed={active}
              title={DAY_FULL[d]}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-bold transition-colors ${
                active
                  ? "border-indigo-500 bg-indigo-500/10 text-indigo-700 dark:border-dark-accent dark:text-dark-accent"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-dark-text2"
              }`}
            >
              {d}
              {pending > 0 && (
                <span className="grid h-3.5 min-w-[14px] place-items-center rounded-full bg-amber-500/20 px-1 text-[8.5px] font-black tabular-nums text-amber-700 dark:text-amber-300">
                  {pending}
                </span>
              )}
            </button>
          );
        })}

        {routine.length > 0 && (
          <button
            onClick={repeatEverything}
            disabled={alreadyDaily}
            title={
              alreadyDaily
                ? "Every task already runs on all days"
                : `Make all ${routine.length} task${routine.length === 1 ? "" : "s"} run on every day (${tab.label})`
            }
            aria-label="Repeat every task on all days"
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[9.5px] font-bold text-indigo-700 transition-colors hover:bg-indigo-500/20 disabled:cursor-default disabled:opacity-45 disabled:hover:bg-indigo-500/10 dark:border-dark-accent/40 dark:text-dark-accent"
          >
            <Repeat className="h-3 w-3" />
            <span>{alreadyDaily ? "All daily" : "Repeat all"}</span>
          </button>
        )}
      </div>

      {/* Progress: the day being edited, with the week behind it for context */}
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-dark-border2 dark:bg-dark-bg3">
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <span className="text-[9.5px] font-bold text-slate-700 dark:text-dark-text2">{DAY_FULL[day]}</span>
          <span className="text-[9.5px] font-semibold tabular-nums text-slate-500 dark:text-dark-text3">
            {items.length ? `${dayDone}/${items.length} · ${pct}%` : "nothing yet"}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-black/40">
          <div
            className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-[width] duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="mt-1 text-[9px] text-slate-400 dark:text-dark-text3">
          {tab.label}: {weekTotals.done}/{weekTotals.total} done
        </p>
      </div>

      {/* Items */}
      <div className="space-y-1">
        {items.length === 0 ? (
          <p className="py-3 text-center text-[10px] italic text-slate-400 dark:text-dark-text3">
            Nothing on {DAY_FULL[day]} yet.
          </p>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="group/row flex items-center gap-2 rounded-lg border border-transparent px-1 py-0.5 transition-colors hover:border-slate-200/70 hover:bg-slate-50/80 dark:hover:border-dark-border2/60 dark:hover:bg-dark-bg3/60"
            >
              <input
                type="checkbox"
                checked={item.done}
                onChange={() => writeDay(items.map((x) => (x.id === item.id ? { ...x, done: !x.done } : x)))}
                aria-label={item.text}
                className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
              />
              <span
                title={item.text}
                className={`min-w-0 flex-1 truncate text-[10.5px] ${
                  item.done
                    ? "text-slate-400 line-through dark:text-dark-text3"
                    : "text-slate-700 dark:text-dark-text2"
                }`}
              >
                {item.text}
              </span>

              {item.repeat && (
                <span className="shrink-0 rounded-full bg-indigo-500/10 px-1.5 py-0.5 text-[8.5px] font-black uppercase tracking-wide text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                  Daily
                </span>
              )}

              <button
                onClick={() => toggleRepeat(item)}
                aria-pressed={!!item.repeat}
                title={item.repeat ? "Stop repeating — keep it only on this day" : `Repeat on all days (${tab.label})`}
                aria-label={item.repeat ? `Stop repeating ${item.text}` : `Repeat ${item.text} on all days`}
                className={`shrink-0 transition-opacity hover:text-indigo-600 dark:hover:text-dark-accent ${
                  item.repeat
                    ? "text-indigo-600 opacity-100 dark:text-dark-accent"
                    : "text-slate-300 opacity-0 group-hover/row:opacity-100 dark:text-dark-text3"
                }`}
              >
                <Repeat className="h-3 w-3" />
              </button>

              <button
                onClick={() => removeItem(item)}
                title={item.repeat ? "Remove from every day" : "Remove"}
                aria-label={`Remove ${item.text}`}
                className="shrink-0 text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover/row:opacity-100 dark:text-dark-text3"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))
        )}
      </div>

      </>
      )}

      {/* Add — shared by both views; a new item lands on the focused day */}
      <div className="flex gap-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder={`Add item for ${DAY_FULL[day]}…`}
          aria-label={`New item for ${DAY_FULL[day]}`}
          className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10.5px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2/70 dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
        />
        <button
          onClick={add}
          disabled={!draft.trim()}
          aria-label="Add item"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md bg-indigo-600 text-white disabled:opacity-40 dark:bg-dark-accent"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/* ── 17 · Column filter ──────────────────────────────────────────────────── */

export const COLUMN_SOURCES = [
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "owner", label: "Owner" },
  { value: "stage", label: "Stage" },
  { value: "content_type", label: "Content type" },
];

/* Lives in boardFilter.ts now: the board applies these same rules, and two
   copies of "what does this column mean" would drift the first time one is
   fixed. */
const columnValue = (column: string, it: PipelineItem, data: PanelData): string =>
  sharedColumnValue(column, it, data.stages);

const COLUMN_FILTER_TONES: Record<string, string> = {
  status: "bg-indigo-500",
  priority: "bg-amber-500",
  owner: "bg-violet-500",
  stage: "bg-emerald-500",
  content_type: "bg-sky-500",
};

export function ColumnFilterBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const [isColumnMenuOpen, setIsColumnMenuOpen] = useState(false);
  const column = (settings.column as string) || "status";
  const picked = new Set(strings(settings.values, []));
  const activeColumn = COLUMN_SOURCES.find((source) => source.value === column) || COLUMN_SOURCES[0];
  const tone = COLUMN_FILTER_TONES[column] || "bg-slate-400";

  const rows = useMemo(() => {
    const out = new Map<string, number>();
    for (const it of data.items) {
      const value = columnValue(column, it, data);
      out.set(value, (out.get(value) ?? 0) + 1);
    }
    return [...out].sort((a, b) => b[1] - a[1]);
  }, [column, data]);

  const matching = picked.size
    ? rows.filter(([value]) => picked.has(value)).reduce((sum, [, count]) => sum + count, 0)
    : data.items.length;

  if (!data.items.length) return <Empty icon={Filter}>No tasks on the board to filter.</Empty>;

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2 dark:border-dark-border2 dark:bg-dark-bg3/50">
        <p className="mb-1.5 px-0.5 text-[9px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Filter by column</p>
        <button
          type="button"
          onClick={() => setIsColumnMenuOpen((open) => !open)}
          aria-expanded={isColumnMenuOpen}
          className="flex w-full items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-left text-[10.5px] font-semibold text-slate-800 transition-colors hover:border-indigo-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2 dark:bg-dark-bg2 dark:text-dark-text"
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${tone}`} />
          <span className="min-w-0 flex-1 truncate">{activeColumn.label}</span>
          <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${isColumnMenuOpen ? "rotate-180" : ""}`} />
        </button>
        {isColumnMenuOpen && (
          <div className="mt-2 grid grid-cols-2 gap-1 rounded-md border border-slate-200 bg-white p-1.5 shadow-sm dark:border-dark-border2 dark:bg-dark-bg2">
            {COLUMN_SOURCES.map((source) => {
              const selected = source.value === column;
              return (
                <button
                  key={source.value}
                  type="button"
                  onClick={() => { onSettingsChange({ column: source.value, values: [] }); setIsColumnMenuOpen(false); }}
                  className={`flex items-center gap-1.5 rounded px-2 py-1.5 text-left text-[10px] font-semibold transition-colors ${selected ? "bg-indigo-50 text-indigo-700 dark:bg-dark-accent/15 dark:text-dark-accent" : "text-slate-600 hover:bg-slate-50 dark:text-dark-text2 dark:hover:bg-dark-bg3"}`}
                >
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${COLUMN_FILTER_TONES[source.value] || "bg-slate-400"}`} />
                  <span className="min-w-0 flex-1 truncate">{source.label}</span>
                  {selected && <Check className="h-3 w-3 shrink-0" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 px-0.5">
        <p className="text-[9px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Choose values</p>
        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3">{picked.size || rows.length}</span>
        {picked.size > 0 && <button type="button" onClick={() => onSettingsChange({ values: [] })} className="ml-auto text-[9px] font-bold text-indigo-600 hover:underline dark:text-dark-accent">Clear all</button>}
      </div>

      <div className="max-h-[168px] space-y-1 overflow-y-auto pr-0.5">
        {rows.map(([value, count]) => {
          const selected = picked.has(value);
          return (
            <button
              key={value}
              type="button"
              onClick={() => onSettingsChange({ values: selected ? [...picked].filter((item) => item !== value) : [...picked, value] })}
              aria-pressed={selected}
              className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[10.5px] transition-colors ${selected ? "border-indigo-300 bg-indigo-50 font-semibold text-indigo-700 dark:border-dark-accent/50 dark:bg-dark-accent/15 dark:text-dark-accent" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-dark-border2/70 dark:bg-dark-bg2 dark:text-dark-text2"}`}
            >
              <span className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${selected ? "border-indigo-500 bg-indigo-500 text-white dark:border-dark-accent dark:bg-dark-accent" : "border-slate-300 bg-white dark:border-dark-border2 dark:bg-dark-bg"}`}>
                {selected && <Check className="h-2.5 w-2.5" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{value}</span>
              <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-slate-500 dark:bg-dark-bg3 dark:text-dark-text3">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-[9.5px] text-slate-500 dark:border-dark-border2 dark:bg-dark-bg3/50 dark:text-dark-text3">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
        <span className="tabular-nums font-semibold text-slate-700 dark:text-dark-text">{matching}</span> of <span className="tabular-nums">{data.items.length}</span> tasks match
      </div>
    </div>
  );
}
const TOOLS = [
  { Icon: Palette, label: "Palette" },
  { Icon: Camera, label: "Camera" },
  { Icon: Gauge, label: "Metrics" },
  { Icon: Ruler, label: "Scale" },
  { Icon: Crop, label: "Crop" },
  { Icon: Clapperboard, label: "Render" },
  { Icon: Crosshair, label: "Target" },
];

export function ToolsGridBody() {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-4 gap-1.5">
        {TOOLS.map(({ Icon, label }) => (
          <button
            key={label}
            aria-label={label}
            className="flex flex-col items-center justify-center rounded-lg border border-slate-200 dark:border-dark-border2/70 bg-slate-50 dark:bg-dark-bg3/50 py-2.5 text-slate-600 dark:text-dark-text2 transition-all hover:border-indigo-400 dark:hover:border-dark-accent/50 hover:bg-indigo-500/10 dark:hover:bg-dark-accent/10 hover:text-indigo-600 dark:hover:text-dark-accent active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 motion-reduce:transition-none"
          >
            <Icon className="h-4 w-4" />
            <span className="mt-1 text-[8.5px] font-medium text-slate-400 dark:text-dark-text3">{label}</span>
          </button>
        ))}
        <button
          aria-label="Add a tool"
          className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 dark:border-dark-border2 bg-slate-50 dark:bg-dark-bg3/20 py-2.5 text-slate-400 dark:text-dark-text3 transition-all hover:border-indigo-500 dark:hover:border-dark-accent hover:text-indigo-600 dark:hover:text-dark-accent active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4" />
          <span className="mt-1 text-[8.5px] font-medium">Add</span>
        </button>
      </div>
    </div>
  );
}

/* ── 13 · Assign ─────────────────────────────────────────────────────────── */

/* "We need assign buttons" — a roster the user owns plus a one-click active
   pick. The roster seeds itself from whoever is already on the board, so a
   non-technical user never starts from an empty box, but they can add and
   remove names freely without touching anything else. */
export function AssignBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const [draft, setDraft] = useState("");

  const fromBoard = useMemo(
    () => [...new Set(data.items.map((it) => it.assigned_user?.trim()).filter(Boolean) as string[])],
    [data.items],
  );
  const roster = strings(settings.roster, fromBoard);
  const active = (settings.active as string) || "";

  const counts = useMemo(
    () => countBy(data.items, (it) => it.assigned_user?.trim() || "Unassigned"),
    [data.items],
  );

  const addPerson = () => {
    const name = draft.trim();
    if (!name || roster.includes(name)) return;
    onSettingsChange({ roster: [...roster, name] });
    setDraft("");
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1.5">
        {roster.map((name, i) => {
          const on = active === name;
          return (
            <button
              key={name}
              onClick={() => onSettingsChange({ active: on ? "" : name })}
              aria-pressed={on}
              className={`group inline-flex items-center gap-1.5 rounded-full border py-1 pl-1 pr-2.5 text-[10px] font-semibold transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 motion-reduce:transition-none ${
                on
                  ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                  : "border-slate-200 dark:border-dark-border2/70 bg-slate-50 dark:bg-dark-bg3/60 text-slate-600 dark:text-dark-text2 hover:border-indigo-400 dark:hover:border-dark-accent/50"
              }`}
            >
              <span
                className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-[8px] font-semibold text-white"
                style={{ background: SERIES[i % SERIES.length] }}
              >
                {name.slice(0, 1).toUpperCase()}
              </span>
              {name}
              <span className="tabular-nums opacity-60">{counts.get(name) ?? 0}</span>
              <span
                role="button"
                tabIndex={-1}
                title={`Remove ${name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSettingsChange({
                    roster: roster.filter((r) => r !== name),
                    active: active === name ? "" : active,
                  });
                }}
                className="ml-0.5 opacity-0 transition-opacity hover:text-rose-400 group-hover:opacity-100"
              >
                <X className="h-2.5 w-2.5" />
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex gap-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addPerson()}
          placeholder="Add a person…"
          aria-label="Add a person to the roster"
          className="min-w-0 flex-1 rounded-md border border-slate-200 dark:border-dark-border2/70 bg-white dark:bg-dark-bg px-2 py-1 text-[10.5px] text-slate-800 dark:text-dark-text outline-none placeholder:text-slate-400 dark:placeholder:text-dark-text3 focus:border-indigo-500 dark:focus:border-dark-accent"
        />
        <button
          onClick={addPerson}
          disabled={!draft.trim()}
          aria-label="Add person"
          className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md bg-indigo-600 dark:bg-dark-accent text-white transition-opacity disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      <p className="text-[9.5px] leading-relaxed text-slate-400 dark:text-dark-text3">
        {active ? (
          <>Assigning to <span className="font-bold text-slate-600 dark:text-dark-text2">{active}</span> · {counts.get(active) ?? 0} tasks</>
        ) : (
          "Tap a name to make them the active assignee."
        )}
      </p>
    </div>
  );
}

/* ── 14 · Dropdown ───────────────────────────────────────────────────────── */

/* "We need drop downs" — either your own list of choices, or pulled live from a
   column on the board so the options stay correct without anyone maintaining
   them.

   The list expands the card instead of floating above it: the panel card clips
   its overflow to keep the header corners clean, so an absolutely-positioned
   menu gets cut off at the card edge. Pushing content down also behaves better
   in a 340px column than a menu that can run off-screen. */
export const DROPDOWN_SOURCES = [
  { value: "manual", label: "My own list" },
  { value: "status", label: "Status (from the board)" },
  { value: "priority", label: "Priority (from the board)" },
  { value: "owner", label: "Owner (from the board)" },
  { value: "stage", label: "Stage (from the board)" },
];

type DropdownOption = {
  label: string;
  Icon: LucideIcon;
  iconClass: string;
  iconSurface: string;
};

const WLIST_CHANNEL_OPTIONS: DropdownOption[] = [
  { label: "Instagram", Icon: Instagram, iconClass: "text-rose-600", iconSurface: "bg-rose-100" },
  { label: "Email", Icon: Mail, iconClass: "text-indigo-600", iconSurface: "bg-indigo-100" },
  { label: "Phone", Icon: Phone, iconClass: "text-emerald-600", iconSurface: "bg-emerald-100" },
  { label: "WhatsApp", Icon: MessageCircle, iconClass: "text-teal-600", iconSurface: "bg-teal-100" },
  { label: "Website Form", Icon: Globe2, iconClass: "text-orange-600", iconSurface: "bg-orange-100" },
  { label: "SMS", Icon: MessageSquare, iconClass: "text-cyan-600", iconSurface: "bg-cyan-100" },
];

const WLIST_PERSONA_OPTIONS: DropdownOption[] = [
  { label: "All personas", Icon: User, iconClass: "text-violet-600", iconSurface: "bg-violet-100" },
  { label: "Retail/Wholesale Hybrid", Icon: User, iconClass: "text-sky-600", iconSurface: "bg-sky-100" },
  { label: "Mother of the Bride", Icon: User, iconClass: "text-pink-600", iconSurface: "bg-pink-100" },
  { label: "Prom/Graduation", Icon: User, iconClass: "text-amber-600", iconSurface: "bg-amber-100" },
];

const WLIST_ASSIGNEE_OPTIONS = ["Felya Sof", "Abhishek S", "Admin", "Ashutosh", "Charisse", "Dushant", "Jitender", "Keshav", "Prerna", "Varinder"];

const WLIST_STORE_OPTIONS: DropdownOption[] = [
  { label: "All stores", Icon: Globe2, iconClass: "text-violet-600", iconSurface: "bg-violet-100" },
  { label: "TDO", Icon: Store, iconClass: "text-blue-600", iconSurface: "bg-blue-100" },
  { label: "WDO", Icon: Store, iconClass: "text-fuchsia-600", iconSurface: "bg-fuchsia-100" },
  { label: "KOS", Icon: Store, iconClass: "text-cyan-600", iconSurface: "bg-cyan-100" },
  { label: "IA", Icon: Store, iconClass: "text-orange-600", iconSurface: "bg-orange-100" },
  { label: "FAIRE", Icon: Store, iconClass: "text-emerald-600", iconSurface: "bg-emerald-100" },
];
type DropdownTone = "default" | "outcome" | "store";

type WListDropdownTemplateProps = {
  title: string;
  options: DropdownOption[];
  value: string;
  open: boolean;
  onToggle: () => void;
  onSelect: (value: string) => void;
  tone?: DropdownTone;
};

function WListDropdownTemplate({ title, options, value, open, onToggle, onSelect, tone = "default" }: WListDropdownTemplateProps) {
  const toneClasses = {
    default: {
      trigger: "",
      selected: "border-indigo-400/50 bg-indigo-500/10 text-indigo-700 dark:bg-dark-accent/15 dark:text-dark-accent",
      menu: "",
      check: "text-indigo-600 dark:text-dark-accent",
    },
    outcome: {
      trigger: "border-emerald-300 hover:border-emerald-500 focus-visible:ring-emerald-500",
      selected: "border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300",
      menu: "border-emerald-200 bg-emerald-50/50",
      check: "text-emerald-600 dark:text-emerald-300",
    },
    store: {
      trigger: "border-violet-300 hover:border-violet-500 focus-visible:ring-violet-500",
      selected: "border-violet-400 bg-violet-50 text-violet-700 dark:border-violet-400 dark:bg-violet-500/15 dark:text-violet-300",
      menu: "border-violet-200 bg-violet-50/50",
      check: "text-violet-600 dark:text-violet-300",
    },
  }[tone];
  const activeOption = options.find((option) => option.label === value);
  const ActiveIcon = activeOption?.Icon;

  return (
    <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-dark-border2">
      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">{title}</p>
      <div className="w-full max-w-[360px] space-y-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={`flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-[11px] transition-colors hover:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2/70 dark:bg-dark-bg dark:hover:border-dark-accent/50 ${toneClasses.trigger}`}
        >
          {ActiveIcon && <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${activeOption.iconSurface}`}><ActiveIcon className={`h-3 w-3 ${activeOption.iconClass}`} /></span>}
          <span className={`min-w-0 flex-1 truncate ${value ? "text-slate-800 dark:text-dark-text" : "text-slate-400 dark:text-dark-text3"}`}>{value || "Select"}</span>
          <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform dark:text-dark-text3 ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <div className={`space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-1.5 shadow-sm dark:border-dark-border2 dark:bg-dark-bg3/60 ${toneClasses.menu}`}>
            {options.map((option) => {
              const selected = value === option.label;
              const OptionIcon = option.Icon;
              return (
                <button
                  key={option.label}
                  type="button"
                  onClick={() => onSelect(option.label)}
                  className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[10.5px] font-medium transition-colors ${
                    selected
                      ? toneClasses.selected
                      : "border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-slate-900 dark:border-dark-border2/70 dark:bg-dark-bg2 dark:text-dark-text2 dark:hover:border-dark-accent/50 dark:hover:text-dark-text"
                  }`}
                >
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${option.iconSurface}`}><OptionIcon className={`h-3 w-3 ${option.iconClass}`} /></span>
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {selected && <Check className={`h-3.5 w-3.5 shrink-0 ${toneClasses.check}`} />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
function AssigneeDropdownTemplate({ value, open, onToggle, onSelect }: { value: string; open: boolean; onToggle: () => void; onSelect: (value: string) => void }) {
  const [query, setQuery] = useState("");
  const matches = WLIST_ASSIGNEE_OPTIONS.filter((name) => name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-dark-border2">
      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Option 3 - Assignee selector</p>
      <div className="w-full max-w-[360px] space-y-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-[11px] transition-colors hover:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2/70 dark:bg-dark-bg dark:hover:border-dark-accent/50"
        >
          <User className="h-3.5 w-3.5 shrink-0 text-indigo-700 dark:text-dark-accent" />
          <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-dark-text">{value}</span>
          <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform dark:text-dark-text3 ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <div className="rounded-lg border border-slate-200 bg-white p-1.5 shadow-sm dark:border-dark-border2 dark:bg-dark-bg2">
            <label className="flex items-center gap-2 rounded-md border border-slate-200 px-2.5 py-2 dark:border-dark-border2">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or add a name..." className="min-w-0 flex-1 bg-transparent text-[10.5px] text-slate-700 outline-none placeholder:text-slate-400 dark:text-dark-text" />
            </label>
            <p className="px-1.5 pb-1 pt-2 text-[9px] font-bold uppercase tracking-wide text-slate-400 dark:text-dark-text3">Team</p>
            <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
              {matches.map((name) => {
                const selected = value === name;
                return (
                  <button key={name} type="button" onClick={() => { onSelect(name); setQuery(""); }} className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[10.5px] font-medium ${selected ? "bg-indigo-50 text-indigo-700 dark:bg-dark-accent/15 dark:text-dark-accent" : "text-slate-700 hover:bg-slate-50 dark:text-dark-text2 dark:hover:bg-dark-bg3"}`}>
                    <User className="h-3.5 w-3.5 shrink-0 text-indigo-700 dark:text-dark-accent" />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
export function DropdownBody({ settings, onSettingsChange }: WidgetBodyProps) {
  const [openTemplate, setOpenTemplate] = useState<"channels" | "personas" | "assignees" | "stores" | null>(null);
  const channelValue = String(settings.channelValue || "Instagram");
  const personaValue = String(settings.personaValue || "All personas");
  const assigneeValue = String(settings.assigneeValue || "Felya Sof");
  const storeValue = String(settings.storeValue || "All stores");

  const toggle = (template: "channels" | "personas" | "assignees" | "stores") => {
    setOpenTemplate((current) => current === template ? null : template);
  };

  return (
    <div className="space-y-4">
      <WListDropdownTemplate title="Option 1 - Channel selector" options={WLIST_CHANNEL_OPTIONS} value={channelValue} open={openTemplate === "channels"} onToggle={() => toggle("channels")} onSelect={(value) => { onSettingsChange({ channelValue: value }); setOpenTemplate(null); }} />
      <WListDropdownTemplate title="Option 2 - Persona selector" options={WLIST_PERSONA_OPTIONS} value={personaValue} open={openTemplate === "personas"} onToggle={() => toggle("personas")} onSelect={(value) => { onSettingsChange({ personaValue: value }); setOpenTemplate(null); }} />
      <AssigneeDropdownTemplate value={assigneeValue} open={openTemplate === "assignees"} onToggle={() => toggle("assignees")} onSelect={(value) => { onSettingsChange({ assigneeValue: value }); setOpenTemplate(null); }} />
      <WListDropdownTemplate title="Option 4 - Store selector" tone="store" options={WLIST_STORE_OPTIONS} value={storeValue} open={openTemplate === "stores"} onToggle={() => toggle("stores")} onSelect={(value) => { onSettingsChange({ storeValue: value }); setOpenTemplate(null); }} />
    </div>
  );
}export type { PanelData };

/* ── Deadline risk ───────────────────────────────────────────────────────────
   The board sorts by stage and owner, so a date slipping past is only visible
   to whoever thinks to look for it. This is the one card that goes looking:
   everything already late, then what is due today and tomorrow, worst first.

   Tasks already finished are left out — a Done task with last week's due date
   is history, not a risk, and padding the list with those is what makes people
   stop reading it. */

type RiskBand = "overdue" | "today" | "tomorrow" | "week";

const RISK_BAND: Record<RiskBand, { label: string; pill: string; dot: string; text: string }> = {
  overdue: {
    label: "Overdue",
    pill: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
    dot: "bg-rose-500",
    text: "text-rose-600 dark:text-rose-400",
  },
  today: {
    label: "Due today",
    pill: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
    dot: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
  },
  tomorrow: {
    label: "Due tomorrow",
    pill: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
    dot: "bg-sky-500",
    text: "text-sky-600 dark:text-sky-400",
  },
  week: {
    label: "Next 7 days",
    pill: "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300",
    dot: "bg-indigo-500",
    text: "text-indigo-600 dark:text-indigo-400",
  },
};

export function DeadlineRiskBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const includeUnassigned = settings.includeUnassigned !== false;
  const [activeTab, setActiveTab] = useState<"all" | RiskBand>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [actionNote, setActionNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [snoozeMenuOpenId, setSnoozeMenuOpenId] = useState<number | null>(null);
  /* The task list scrolls, and an overflow ancestor clips an absolutely
     positioned child no matter its z-index — with a single task the menu was
     clipped almost entirely. Anchor it to the button's viewport rect and
     portal it to <body> so nothing can crop it. */
  const [snoozeAnchor, setSnoozeAnchor] = useState<DOMRect | null>(null);

  const openSnoozeMenu = (item: PipelineItem, el: HTMLElement) => {
    if (snoozeMenuOpenId === item.id) {
      setSnoozeMenuOpenId(null);
      return;
    }
    setSnoozeAnchor(el.getBoundingClientRect());
    setSnoozeMenuOpenId(item.id);
  };

  const [updateMeta] = useUpdatePipelineItemMetaMutation();

  const allRows = useMemo(() => {
    const today = iso(new Date());
    const tomorrowDate = new Date();
    tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tomorrow = iso(tomorrowDate);

    const nextWeekDate = new Date();
    nextWeekDate.setDate(nextWeekDate.getDate() + 7);
    const nextWeek = iso(nextWeekDate);

    const out: { item: PipelineItem; band: RiskBand; days: number }[] = [];
    for (const it of data.items) {
      const due = it.due_date?.slice(0, 10);
      if (!due) continue;
      if (getEffectiveStatus(it) === "Done") continue;
      if (!includeUnassigned && !it.assigned_user?.trim()) continue;

      let band: RiskBand | null = null;
      if (due < today) {
        band = "overdue";
      } else if (due === today) {
        band = "today";
      } else if (due === tomorrow) {
        band = "tomorrow";
      } else if (due > tomorrow && due <= nextWeek) {
        band = "week";
      }
      if (!band) continue;

      const days = Math.round(
        (Date.parse(`${today}T00:00:00`) - Date.parse(`${due}T00:00:00`)) / 86_400_000,
      );
      out.push({ item: it, band, days });
    }

    const order: Record<RiskBand, number> = { overdue: 0, today: 1, tomorrow: 2, week: 3 };
    return out.sort((a, b) => order[a.band] - order[b.band] || b.days - a.days);
  }, [data.items, includeUnassigned]);

  const counts = useMemo(() => {
    return allRows.reduce(
      (acc, r) => ({ ...acc, [r.band]: (acc[r.band] ?? 0) + 1, all: (acc.all ?? 0) + 1 }),
      { all: 0, overdue: 0, today: 0, tomorrow: 0, week: 0 } as Record<"all" | RiskBand, number>,
    );
  }, [allRows]);

  const criticalCount = useMemo(() => {
    return allRows.filter((r) => {
      const p = getPriority(r.item);
      return p === "Urgent" || p === "High";
    }).length;
  }, [allRows]);

  const filteredRows = useMemo(() => {
    return allRows.filter((r) => {
      if (activeTab !== "all" && r.band !== activeTab) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const name = (r.item.image_label || `Task ${r.item.id}`).toLowerCase();
        const user = (r.item.assigned_user || "").toLowerCase();
        const style = (r.item.style || "").toLowerCase();
        if (!name.includes(q) && !user.includes(q) && !style.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, activeTab, searchQuery]);

  const handleMarkDone = async (item: PipelineItem) => {
    setBusyId(item.id);
    setActionNote(null);
    try {
      await updateMeta({
        connectionKey: data.connectionKey,
        itemId: item.id,
        status: "Done",
      }).unwrap();
      setActionNote({ kind: "ok", text: `✓ "${item.image_label || `Task ${item.id}`}" marked as Done.` });
      setTimeout(() => setActionNote(null), 3500);
    } catch (err) {
      setActionNote({ kind: "err", text: err instanceof Error ? err.message : "Failed to mark done" });
    } finally {
      setBusyId(null);
    }
  };

  const handleSnooze = async (item: PipelineItem, daysToAdd: number) => {
    setBusyId(item.id);
    setSnoozeMenuOpenId(null);
    setActionNote(null);
    try {
      const base = item.due_date ? new Date(`${item.due_date.slice(0, 10)}T00:00:00`) : new Date();
      base.setDate(base.getDate() + daysToAdd);
      const newDue = iso(base);
      await updateMeta({
        connectionKey: data.connectionKey,
        itemId: item.id,
        dueDate: newDue,
      }).unwrap();
      setActionNote({ kind: "ok", text: `⏰ Extended deadline to ${newDue} (+${daysToAdd}d).` });
      setTimeout(() => setActionNote(null), 3500);
    } catch (err) {
      setActionNote({ kind: "err", text: err instanceof Error ? err.message : "Failed to snooze deadline" });
    } finally {
      setBusyId(null);
    }
  };

  const handleEscalate = async (item: PipelineItem) => {
    setBusyId(item.id);
    setActionNote(null);
    try {
      await updateMeta({
        connectionKey: data.connectionKey,
        itemId: item.id,
        priority: "Urgent",
      }).unwrap();
      setActionNote({ kind: "ok", text: `🔥 Priority escalated to Urgent.` });
      setTimeout(() => setActionNote(null), 3500);
    } catch (err) {
      setActionNote({ kind: "err", text: err instanceof Error ? err.message : "Failed to escalate" });
    } finally {
      setBusyId(null);
    }
  };

  if (!data.items.length) return <Empty icon={CalendarClock}>No tasks on the board yet.</Empty>;

  return (
    <div className="space-y-2.5">
      {/* ── Executive Summary Metric Bar ──────────────────────────── */}
      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-1.5 dark:border-dark-border2 dark:bg-dark-bg3/50">
        <div className="flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 shadow-sm dark:bg-dark-bg2">
          <div className="grid h-5 w-5 place-items-center rounded bg-rose-100 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300">
            <AlertTriangle className="h-3 w-3" />
          </div>
          <div className="min-w-0">
            <span className="block text-[8px] font-bold uppercase text-slate-400 dark:text-dark-text3">Overdue</span>
            <span className="text-xs font-black text-rose-600 dark:text-rose-400 tabular-nums">{counts.overdue}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 shadow-sm dark:bg-dark-bg2">
          <div className="grid h-5 w-5 place-items-center rounded bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-300">
            <Clock className="h-3 w-3" />
          </div>
          <div className="min-w-0">
            <span className="block text-[8px] font-bold uppercase text-slate-400 dark:text-dark-text3">Today/Tmrw</span>
            <span className="text-xs font-black text-amber-600 dark:text-amber-400 tabular-nums">{counts.today + counts.tomorrow}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 shadow-sm dark:bg-dark-bg2">
          <div className="grid h-5 w-5 place-items-center rounded bg-indigo-100 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300">
            <Flame className="h-3 w-3" />
          </div>
          <div className="min-w-0">
            <span className="block text-[8px] font-bold uppercase text-slate-400 dark:text-dark-text3">High/Urgent</span>
            <span className="text-xs font-black text-indigo-600 dark:text-indigo-400 tabular-nums">{criticalCount}</span>
          </div>
        </div>
      </div>

      {/* ── Action Feedback Toast Banner ──────────────────────────── */}
      {actionNote && (
        <div
          className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-bold animate-fadeIn ${
            actionNote.kind === "ok"
              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/20"
              : "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-200 dark:border-rose-500/20"
          }`}
        >
          {actionNote.kind === "ok" ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <AlertTriangle className="h-3 w-3 shrink-0" />}
          <span className="truncate">{actionNote.text}</span>
        </div>
      )}

      {/* ── Search & Filter Bar ──────────────────────────────────── */}
      <div className="flex w-full items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-dark-text3" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search task, assignee or style…"
            className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-[11px] font-medium text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2 dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
          />
        </div>

        <button
          type="button"
          onClick={() => onSettingsChange({ includeUnassigned: !includeUnassigned })}
          aria-pressed={includeUnassigned}
          title="Include tasks nobody owns yet"
          className={`h-8 shrink-0 rounded-lg border px-3 text-[10px] font-bold transition-colors cursor-pointer ${
            includeUnassigned
              ? "border-indigo-500/50 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
              : "border-slate-200 bg-white text-slate-500 hover:text-slate-800 dark:border-dark-border2/70 dark:bg-dark-bg dark:text-dark-text3 dark:hover:text-dark-text2"
          }`}
        >
          Unassigned
        </button>
      </div>

      {/* ── Horizon Tabs ─────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => setActiveTab("all")}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-bold transition-all cursor-pointer ${
            activeTab === "all"
              ? "border-indigo-600 bg-indigo-600 text-white shadow-sm dark:bg-dark-accent"
              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2"
          }`}
        >
          <span>All</span>
          <span className="tabular-nums opacity-90">{counts.all}</span>
        </button>

        {(["overdue", "today", "tomorrow", "week"] as const).map((band) =>
          counts[band] > 0 || activeTab === band ? (
            <button
              key={band}
              type="button"
              onClick={() => setActiveTab(band)}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-bold transition-all cursor-pointer ${
                activeTab === band
                  ? `${RISK_BAND[band].pill} font-black ring-2 ring-current/40 shadow-sm`
                  : `${RISK_BAND[band].pill} opacity-75 hover:opacity-100`
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${RISK_BAND[band].dot}`} />
              <span>{RISK_BAND[band].label}</span>
              <span className="tabular-nums">{counts[band]}</span>
            </button>
          ) : null,
        )}
      </div>

      {/* ── Task List with Quick Action Trays ─────────────────────── */}
      {filteredRows.length === 0 ? (
        <Empty icon={CalendarClock}>
          {searchQuery ? "No matching deadline risk tasks found." : "No tasks in this time horizon."}
        </Empty>
      ) : (
        <ul className="max-h-[260px] space-y-1.5 overflow-y-auto pr-0.5">
          {filteredRows.map(({ item, band, days }) => {
            const priority = getPriority(item);
            const isBusy = busyId === item.id;
            const isSnoozeOpen = snoozeMenuOpenId === item.id;

            return (
              <li
                key={item.id}
                className="group relative rounded-xl border border-slate-200 bg-white p-2 text-left transition-all hover:border-indigo-300 hover:shadow-sm dark:border-dark-border2 dark:bg-dark-bg3/60 dark:hover:border-dark-accent/50 dark:hover:bg-dark-bg2"
              >
                <div className="flex items-start gap-2">
                  <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${RISK_BAND[band].dot}`} />
                  
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent("openTaskPopup", { detail: { id: item.id } }))}
                        className="truncate text-[11px] font-bold text-slate-800 hover:text-indigo-600 dark:text-dark-text dark:hover:text-dark-accent cursor-pointer text-left"
                      >
                        {item.image_label || `Task ${item.id}`}
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        {priority && priority !== "Low" && (
                          <span
                            className={`rounded px-1.5 py-0.2 text-[8px] font-black uppercase ${
                              priority === "Urgent"
                                ? "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300"
                                : priority === "High"
                                ? "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
                                : "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300"
                            }`}
                          >
                            {priority}
                          </span>
                        )}
                        <span
                          className={`rounded-full border px-1.5 py-0.2 text-[8.5px] font-bold tabular-nums ${RISK_BAND[band].pill}`}
                        >
                          {band === "overdue"
                            ? `${days}d late`
                            : band === "today"
                            ? "today"
                            : band === "tomorrow"
                            ? "tomorrow"
                            : `in ${-days}d`}
                        </span>
                      </div>
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[9.5px] text-slate-500 dark:text-dark-text3">
                      <span>👤 {item.assigned_user?.trim() || "Unassigned"}</span>
                      {item.style && <span>· 🎨 {item.style}</span>}
                      {item.due_date && <span>· 📅 {item.due_date.slice(0, 10)}</span>}
                    </div>

                    {/* ── Quick In-Widget Action Buttons ────────────── */}
                    <div className="mt-1.5 flex items-center gap-1 border-t border-slate-100 pt-1.5 dark:border-dark-border2/60">
                      {/* Mark Done */}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleMarkDone(item)}
                        title="Mark task as Done"
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[9px] font-bold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25 transition-colors cursor-pointer"
                       aria-busy={isBusy}>
                        {<Check className="h-2.5 w-2.5" />}
                        <span>Done</span>
                      {isBusy && <span className="sr-only">Working…</span>}</button>

                      {/* Snooze Trigger */}
                      <div className="relative">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={(e) => openSnoozeMenu(item, e.currentTarget)}
                          title="Snooze deadline"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[9px] font-bold text-slate-600 hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-50 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text2 dark:hover:border-dark-accent transition-colors cursor-pointer"
                        >
                          <Clock className="h-2.5 w-2.5" />
                          <span>Snooze</span>
                          <ChevronDown className="h-2.5 w-2.5 opacity-60" />
                        </button>

                        {/* Dropdown Snooze Options */}
                        {isSnoozeOpen && snoozeAnchor && createPortal(
                          <>
                            <div className="fixed inset-0 z-[998]" onClick={() => setSnoozeMenuOpenId(null)} />
                            <div
                              className="fixed z-[999] flex w-[110px] flex-col gap-0.5 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-dark-border2 dark:bg-dark-bg2 animate-fadeIn"
                              style={{
                                left: Math.min(snoozeAnchor.left, window.innerWidth - 118),
                                /* flip above the button when the bottom of the
                                   viewport is closer than the menu is tall */
                                top: snoozeAnchor.bottom + 92 > window.innerHeight
                                  ? snoozeAnchor.top - 92
                                  : snoozeAnchor.bottom + 4,
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => handleSnooze(item, 1)}
                                className="rounded px-2 py-1 text-left text-[9.5px] font-medium text-slate-700 hover:bg-slate-50 dark:text-dark-text dark:hover:bg-dark-bg3 cursor-pointer"
                              >
                                +1 Day
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSnooze(item, 3)}
                                className="rounded px-2 py-1 text-left text-[9.5px] font-medium text-slate-700 hover:bg-slate-50 dark:text-dark-text dark:hover:bg-dark-bg3 cursor-pointer"
                              >
                                +3 Days
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSnooze(item, 7)}
                                className="rounded px-2 py-1 text-left text-[9.5px] font-medium text-slate-700 hover:bg-slate-50 dark:text-dark-text dark:hover:bg-dark-bg3 cursor-pointer"
                              >
                                +1 Week
                              </button>
                            </div>
                          </>,
                          document.body,
                        )}
                      </div>

                      {/* Escalate to Urgent */}
                      {priority !== "Urgent" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleEscalate(item)}
                          title="Escalate priority to Urgent"
                          className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50/60 px-2 py-0.5 text-[9px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20 transition-colors cursor-pointer"
                        >
                          <Flame className="h-2.5 w-2.5" />
                          <span>Urgent</span>
                        </button>
                      )}

                      {/* Open Full Task Popup */}
                      <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent("openTaskPopup", { detail: { id: item.id } }))}
                        className="ml-auto inline-flex items-center gap-0.5 text-[9px] font-bold text-indigo-600 hover:underline dark:text-dark-accent cursor-pointer"
                      >
                        <span>Open</span>
                        <ArrowUpRight className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ── Quick task dispatcher ───────────────────────────────────────────────────
   Raising a routine task should not mean opening a modal and filling a form
   that is the same eight times out of ten. A preset is a name and a priority;
   pressing it writes a real row through the same two mutations the Create Task
   modal uses, so what lands on the board is indistinguishable from a hand-made
   task.

   Presets live in settings, so a team edits its own list and it follows them
   across machines with the rest of the panel. */

type QuickPreset = { id: string; label: string; priority: string };

const DEFAULT_QUICK_PRESETS: QuickPreset[] = [
  { id: "qp-shoot", label: "Product shoot", priority: "High" },
  { id: "qp-retouch", label: "Retouch batch", priority: "Medium" },
  { id: "qp-video", label: "Video edit", priority: "Medium" },
  { id: "qp-urgent", label: "Urgent fix", priority: "Urgent" },
];

const isQuickPreset = (v: unknown) =>
  !!v && typeof v === "object" && typeof (v as QuickPreset).label === "string";

/** The readable reason out of an RTK Query rejection, an Error, or neither. */
function apiErrorText(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const e = err as { data?: unknown; error?: string; status?: number | string };
    const detail = (e.data as { detail?: unknown } | undefined)?.detail;
    if (typeof detail === "string" && detail.trim()) return detail;
    if (typeof e.data === "string" && e.data.trim()) return e.data;
    if (typeof e.error === "string" && e.error.trim()) return e.error;
    if (e.status === 403) return "You do not have edit rights on this board.";
    if (e.status === 401) return "Your session expired — sign in again.";
    if (e.status) return `${fallback} (server said ${e.status})`;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function QuickTaskBody({ settings, data, onSettingsChange }: WidgetBodyProps) {
  const [createItem] = useCreatePipelineItemMutation();
  const [updateMeta] = useUpdatePipelineItemMetaMutation();
  const metaQuery = useGetTaskMetaQuery();

  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Custom Task Creation form state
  const [taskName, setTaskName] = useState("");
  const [selectedPriority, setSelectedPriority] = useState<string>("Medium");
  const [newPresetDraft, setNewPresetDraft] = useState("");
  const [showAddPreset, setShowAddPreset] = useState(false);
  const [assigneeOpen, setAssigneeOpen] = useState(false);
  const [priorityOpen, setPriorityOpen] = useState(false);

  // Safe fallback to default presets if settings.presets is empty or invalid
  const presets = useMemo(() => {
    const raw = settings.presets;
    if (Array.isArray(raw) && raw.length > 0 && raw.every(isQuickPreset)) {
      return raw as QuickPreset[];
    }
    return DEFAULT_QUICK_PRESETS;
  }, [settings.presets]);

  const assignee = (settings.assignee as string) || "";

  /* Authoritative directory users combined with board assignees */
  const owners = useMemo(() => {
    const fromMeta = (metaQuery.data?.assignees || [])
      .map((u) => String(u.name || "").trim())
      .filter(Boolean);
    const fromItems = data.items
      .map((it) => it.assigned_user?.trim())
      .filter(Boolean) as string[];
    return [...new Set([...fromMeta, ...fromItems])].sort((a, b) => a.localeCompare(b));
  }, [metaQuery.data, data.items]);

  const dispatchTask = async (title: string, priority: string) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    if (!data.connectionKey) {
      setNote({ kind: "err", text: "No sheet connected, so there is nowhere to add it." });
      return;
    }
    setBusy(cleanTitle);
    setNote(null);
    try {
      const created = (await createItem({
        connectionKey: data.connectionKey,
        label: cleanTitle,
        status: "Working on it",
      }).unwrap()) as { id?: number };

      const itemId = Number(created?.id || 0);
      if (itemId > 0) {
        await updateMeta({
          connectionKey: data.connectionKey,
          itemId,
          priority,
          assignedUser: assignee,
        }).unwrap();
      }
      setNote({ kind: "ok", text: `Task "${cleanTitle}" added to the board.` });
      setTaskName("");
    } catch (err) {
      /* RTK Query rejects with { status, data: { detail } }, which is not an
         Error — so `instanceof Error` always missed and every failure read
         "Could not add that task." with the server's actual reason discarded. */
      setNote({ kind: "err", text: apiErrorText(err, "Could not add that task.") });
    } finally {
      setBusy(null);
    }
  };

  const addPreset = () => {
    const label = newPresetDraft.trim();
    if (!label) return;
    onSettingsChange({
      presets: [...presets, { id: `qp-${Date.now()}`, label, priority: selectedPriority || "Medium" }],
    });
    setNewPresetDraft("");
    setShowAddPreset(false);
  };

  return (
    <div className="space-y-3">
      {/* Section 1: Quick 1-Tap Presets */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 dark:text-dark-text3">
          <span className="uppercase tracking-wider">Quick Presets</span>
          <button
            type="button"
            onClick={() => setShowAddPreset((p) => !p)}
            className="text-[9.5px] font-semibold text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
          >
            {showAddPreset ? "Cancel" : "+ Custom"}
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <span key={preset.id} className="group/qp relative inline-flex">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => dispatchTask(preset.label, preset.priority)}
                title={`Click to dispatch "${preset.label}" (${preset.priority})`}
                className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50/90 py-1 pl-2.5 pr-5 text-[10px] font-bold text-indigo-700 transition-all hover:bg-indigo-100 active:scale-95 disabled:opacity-40 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300 dark:hover:bg-indigo-500/20 cursor-pointer shadow-2xs"
               aria-busy={busy === preset.label}>
                {(
                  <Plus className="h-3 w-3 opacity-70" />
                )}
                <span>{preset.label}</span>
                <span className="text-[8.5px] font-medium opacity-60">({preset.priority})</span>
              {busy === preset.label && <span className="sr-only">Working…</span>}</button>
              <button
                type="button"
                onClick={() => onSettingsChange({ presets: presets.filter((p) => p.id !== preset.id) })}
                aria-label={`Remove ${preset.label}`}
                className="absolute right-1 top-1/2 -translate-y-1/2 text-indigo-400 opacity-0 transition-opacity hover:text-rose-500 group-hover/qp:opacity-100 cursor-pointer p-0.5"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>

        {showAddPreset && (
          <div className="flex gap-1.5 pt-1">
            <input
              value={newPresetDraft}
              onChange={(e) => setNewPresetDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addPreset()}
              placeholder="Preset name (e.g. Lookbook Edit)…"
              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10.5px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2/70 dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
            />
            <button
              type="button"
              onClick={addPreset}
              disabled={!newPresetDraft.trim()}
              className="rounded-md bg-indigo-600 px-2.5 py-1 text-[10px] font-bold text-white transition-opacity hover:bg-indigo-700 disabled:opacity-40 dark:bg-dark-accent cursor-pointer"
            >
              Save
            </button>
          </div>
        )}
      </div>

      {/* Section 2: Direct Task Creation Form */}
      <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5 dark:border-dark-border2/70 dark:bg-dark-bg3/40">
        <span className="block text-[9.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-dark-text3">
          Create & Dispatch Task
        </span>

        <div className="space-y-1.5">
          <input
            value={taskName}
            onChange={(e) => setTaskName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && dispatchTask(taskName, selectedPriority)}
            placeholder="Type task name and press enter…"
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2 dark:bg-dark-bg dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
          />

          <div className="flex items-center gap-1.5">
            {/* In-Flow Assignee Trigger */}
            <button
              type="button"
              onClick={() => {
                setAssigneeOpen((prev) => !prev);
                setPriorityOpen(false);
              }}
              className={`flex h-7 min-w-0 flex-1 items-center justify-between gap-1 rounded-md border px-2 text-[10px] font-semibold outline-none transition-colors cursor-pointer ${
                assigneeOpen
                  ? "border-indigo-500 bg-indigo-50/50 text-indigo-700 dark:border-dark-accent dark:bg-dark-accent/10 dark:text-dark-text"
                  : "border-slate-200 bg-white text-slate-700 hover:border-indigo-300 dark:border-dark-border2 dark:bg-dark-bg dark:text-dark-text2"
              }`}
            >
              <span className="truncate">👤 {assignee || "Unassigned"}</span>
              <ChevronDown className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${assigneeOpen ? "rotate-180" : ""}`} />
            </button>

            {/* In-Flow Priority Trigger */}
            <button
              type="button"
              onClick={() => {
                setPriorityOpen((prev) => !prev);
                setAssigneeOpen(false);
              }}
              className={`flex h-7 w-[85px] shrink-0 items-center justify-between gap-1 rounded-md border px-2 text-[10px] font-semibold outline-none transition-colors cursor-pointer ${
                priorityOpen
                  ? "border-indigo-500 bg-indigo-50/50 text-indigo-700 dark:border-dark-accent dark:bg-dark-accent/10 dark:text-dark-text"
                  : "border-slate-200 bg-white text-slate-700 hover:border-indigo-300 dark:border-dark-border2 dark:bg-dark-bg dark:text-dark-text2"
              }`}
            >
              <span className="truncate">{selectedPriority}</span>
              <ChevronDown className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${priorityOpen ? "rotate-180" : ""}`} />
            </button>

            {/* Dispatch Button */}
            <button
              type="button"
              disabled={!taskName.trim() || busy !== null}
              onClick={() => dispatchTask(taskName, selectedPriority)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-indigo-600 px-3 py-1 text-[10.5px] font-bold text-white transition-all hover:bg-indigo-700 active:scale-95 disabled:opacity-40 dark:bg-dark-accent cursor-pointer shadow-xs"
             aria-busy={busy === taskName}>
              {<Rocket className="h-3 w-3" />}
              <span>Add</span>
            {busy === taskName && <span className="sr-only">Working…</span>}</button>
          </div>

          {/* In-Flow Expandable Assignee List (Zero Clipping) */}
          {assigneeOpen && (
            <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-inner dark:border-dark-border2 dark:bg-dark-bg animate-fadeIn">
              <div className="px-2 py-1 text-[8.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-dark-text3">
                Select Assignee ({owners.length} available)
              </div>
              <button
                type="button"
                onClick={() => {
                  onSettingsChange({ assignee: "" });
                  setAssigneeOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[10px] font-medium transition-colors cursor-pointer ${
                  !assignee
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 font-bold"
                    : "text-slate-700 hover:bg-slate-50 dark:text-dark-text dark:hover:bg-dark-bg3"
                }`}
              >
                <span>👤 Unassigned</span>
                {!assignee && <Check className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />}
              </button>
              {owners.map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => {
                    onSettingsChange({ assignee: o });
                    setAssigneeOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[10px] font-medium transition-colors cursor-pointer ${
                    assignee === o
                      ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 font-bold"
                      : "text-slate-700 hover:bg-slate-50 dark:text-dark-text dark:hover:bg-dark-bg3"
                  }`}
                >
                  <span className="truncate">👤 {o}</span>
                  {assignee === o && <Check className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />}
                </button>
              ))}
            </div>
          )}

          {/* In-Flow Expandable Priority Selector (Zero Clipping) */}
          {priorityOpen && (
            <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5 shadow-inner dark:border-dark-border2 dark:bg-dark-bg animate-fadeIn">
              {["Low", "Medium", "High", "Urgent"].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setSelectedPriority(p);
                    setPriorityOpen(false);
                  }}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[10px] font-bold transition-all cursor-pointer ${
                    selectedPriority === p
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text"
                  }`}
                >
                  <span>{p}</span>
                  {selectedPriority === p && <Check className="h-3 w-3" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {note && (
        <p
          className={`text-[9.5px] font-bold ${
            note.kind === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
          }`}
        >
          {note.text}
        </p>
      )}
    </div>
  );
}
