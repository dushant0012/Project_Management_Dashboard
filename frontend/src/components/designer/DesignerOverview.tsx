import { PanelTitle } from "../products/PanelTitle";
import { PageLoadingBoundary } from "../ui/PageLoadingBoundary";
import PageSkeleton from "../ui/PageSkeleton";
import { SkBlock, SkChart } from "../ui/SkeletonPrimitives";
import { useState, useMemo, type ComponentType, type ReactNode } from "react";
import {
  useGetDesignerPipelineStagesQuery,
  useGetDesignerPipelineItemsQuery,
  useUpdatePipelineItemMetaMutation,
} from "../../store/driveApi";
import { Image as ImageIcon, GripHorizontal, BarChart3, ChevronLeft, ChevronRight, CalendarDays, RotateCcw } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import {
  withToken,
  SafeImage,
  getEffectiveStatus,
  getEffectiveProgress,
  useDebouncedCallback,
  StatusPill,
  STATUS_CONFIG,
  STATUS_LEVELS,
  COMPLETION_PENDING_STATUS,
  COMPLETION_REJECTED_STATUS,
  type StatusLevel,
  type PipelineItem,
} from "./pipelineShared";

/* Official monday (Vibe) status colors — single source of truth in pipelineShared. */
const STATUS_HEX: Record<StatusLevel, string> = {
  "Working on it": STATUS_CONFIG["Working on it"].bg,
  Done: STATUS_CONFIG.Done.bg,
  Stuck: STATUS_CONFIG.Stuck.bg,
  "Not Started": STATUS_CONFIG["Not Started"].bg,
  Open: STATUS_CONFIG.Open.bg,
  [COMPLETION_PENDING_STATUS]: STATUS_CONFIG[COMPLETION_PENDING_STATUS].bg,
  [COMPLETION_REJECTED_STATUS]: STATUS_CONFIG[COMPLETION_REJECTED_STATUS].bg,
};

/* Accent per panel — inline styles (not Tailwind classes) so index.css light-mode
   overrides can never repaint them: identical rendering in dark and light. */
const PANEL_ACCENT = {
  chart: "#6366f1",    // indigo
  calendar: "#0ea5e9", // sky
  progress: "#a855f7", // purple
};

/** Standardized panel header: fixed height so every card's content starts on the
    same line, with the title rendered as a coloured pill. */
function PanelHeader({
  icon: Icon,
  title,
  accent,
  right,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  accent: string;
  right?: ReactNode;
}) {
  return (
    <div className="shrink-0 h-8 flex items-center justify-between gap-2 mb-2">
      <span
        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap"
        style={{ background: `${accent}1f`, color: accent, borderColor: `${accent}59` }}
      >
        <Icon className="w-3.5 h-3.5" />
        {title}
      </span>
      {right && <div className="flex items-center gap-1.5 shrink-0">{right}</div>}
    </div>
  );
}

function StatPill({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-dark-border2 bg-dark-bg2/50 px-2.5 py-1">
      <span className="w-2 h-2 rounded-full" style={{ background: color }} />
      <span className="text-[10px] text-dark-text3 font-semibold uppercase">{label}</span>
      <span className="text-xs font-bold text-dark-text">{value}</span>
    </div>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s: number, p: any) => s + (p.value || 0), 0);
  return (
    <div className="rounded-lg border border-dark-border2 bg-dark-bg2 shadow-xl px-3 py-2 text-xs">
      <div className="font-bold text-dark-text mb-1">{label}</div>
      {payload
        .filter((p: any) => p.value > 0)
        .map((p: any) => (
          <div key={p.dataKey} className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
            <span className="text-dark-text2">{p.dataKey}</span>
            <span className="ml-auto font-bold text-dark-text">
              {p.value} ({total ? Math.round((p.value / total) * 100) : 0}%)
            </span>
          </div>
        ))}
    </div>
  );
}

interface Props {
  connectionKey: string;
}

export default function DesignerOverview({ connectionKey }: Props) {
  const effectiveKey = connectionKey || "";

  const { data: stages = [], isLoading: stagesLoading } = useGetDesignerPipelineStagesQuery(
    { connectionKey: effectiveKey },
    { skip: !effectiveKey },
  );
  const { data: items = [], isLoading: itemsLoading } = useGetDesignerPipelineItemsQuery(
    { connectionKey: effectiveKey },
    { skip: !effectiveKey, pollingInterval: 30000 },
  );

  const safeStages = Array.isArray(stages) ? stages : [];
  const safeItems = Array.isArray(items) ? items : [];
  const [updateMeta] = useUpdatePipelineItemMetaMutation();

  const [draft, setDraft] = useState<Record<number, number>>({});
  const saveProgress = useDebouncedCallback((itemId: number, value: number, currentStatus?: StatusLevel) => {
    const patch: { progress: number; status?: StatusLevel } = { progress: value };
    if (value === 100 && currentStatus !== "Done") {
      patch.status = "Done";
    } else if (value < 100 && currentStatus === "Done") {
      patch.status = "Working on it";
    }
    updateMeta({ connectionKey: effectiveKey, itemId, ...patch });
  }, 350);
  const [hidden, setHidden] = useState<Set<StatusLevel>>(new Set());
  const [calendarDate, setCalendarDate] = useState(() => new Date());

  const progressOf = (item: PipelineItem) => (draft[item.id] !== undefined ? draft[item.id] : getEffectiveProgress(item, safeStages.length));
  const onProgress = (item: PipelineItem, raw: number) => {
    const v = Math.max(0, Math.min(100, Number.isNaN(raw) ? 0 : raw));
    setDraft((prev) => ({ ...prev, [item.id]: v }));
    saveProgress(item.id, v, getEffectiveStatus(item));
  };
  const onStatus = (itemId: number, status: StatusLevel) => {
    const patch: { status: StatusLevel; progress?: number } = { status };
    if (status === "Done") {
      patch.progress = 100;
      setDraft((prev) => ({ ...prev, [itemId]: 100 }));
    } else if (status === "Not Started") {
      patch.progress = 0;
      setDraft((prev) => ({ ...prev, [itemId]: 0 }));
    } else if (status === "Working on it" || status === "Stuck") {
      const cur = draft[itemId];
      if (cur === 100 || cur === 0) {
        patch.progress = 50;
        setDraft((prev) => ({ ...prev, [itemId]: 50 }));
      } else {
        setDraft((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
      }
    }
    updateMeta({ connectionKey: effectiveKey, itemId, ...patch });
  };
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const toggleStatus = (s: StatusLevel) =>
    setHidden((prev) => {
      const next = new Set(prev);
      next.has(s) ? next.delete(s) : next.add(s);
      return next;
    });

  /* Filter items by selected date if date filter active */
  const dateFilteredItems = useMemo(() => {
    if (!selectedDate) return safeItems;
    return safeItems.filter((it) => it && it.due_date === selectedDate);
  }, [safeItems, selectedDate]);

  const statusCounts = useMemo(() => {
    const c: Record<StatusLevel, number> = {
      "Working on it": 0,
      Done: 0,
      Stuck: 0,
      "Not Started": 0,
      Open: 0,
      [COMPLETION_PENDING_STATUS]: 0,
      [COMPLETION_REJECTED_STATUS]: 0,
    };
    dateFilteredItems.forEach((it) => {
      const st = getEffectiveStatus(it);
      c[st] = (c[st] || 0) + 1;
    });
    return c;
  }, [dateFilteredItems]);

  /* Task Status Over Time — grouped by month (due date, fallback created_at) */
  const chartData = useMemo(() => {
    const map = new Map<string, any>();
    dateFilteredItems.forEach((it) => {
      const ds = it.due_date || it.created_at;
      const d = ds ? new Date(ds.length === 10 ? `${ds}T00:00:00` : ds) : null;
      const valid = d && !Number.isNaN(d.getTime());
      const sortKey = valid ? `${d!.getFullYear()}-${String(d!.getMonth() + 1).padStart(2, "0")}` : "zzzz";
      const month = valid ? d!.toLocaleString("en-US", { month: "short", year: "numeric" }) : "No date";
      if (!map.has(sortKey)) map.set(sortKey, { sortKey, month, "Working on it": 0, Done: 0, Stuck: 0, "Not Started": 0 });
      map.get(sortKey)[getEffectiveStatus(it)]++;
    });
    return [...map.values()].sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
  }, [dateFilteredItems]);

  /* Due-date map for the calendar */
  const dueMap = useMemo(() => {
    const m = new Map<string, PipelineItem[]>();
    items.forEach((it) => {
      if (it.due_date) {
        if (!m.has(it.due_date)) m.set(it.due_date, []);
        m.get(it.due_date)!.push(it as PipelineItem);
      }
    });
    return m;
  }, [items]);

  const visibleItems = useMemo(
    () => dateFilteredItems.filter((it) => !hidden.has(getEffectiveStatus(it))),
    [dateFilteredItems, hidden],
  );

  /* Calendar helpers */
  const calYear = calendarDate.getFullYear();
  const calMonth = calendarDate.getMonth();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const firstDayOfWeek = (new Date(calYear, calMonth, 1).getDay() + 6) % 7;
  const today = new Date();
  const isToday = (d: number) => today.getFullYear() === calYear && today.getMonth() === calMonth && today.getDate() === d;
  const dayKey = (d: number) => `${calYear}-${String(calMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const monthName = new Date(calYear, calMonth).toLocaleString("en-US", { month: "long", year: "numeric" });

  if (!effectiveKey || stagesLoading || itemsLoading) {
    return <PageLoadingBoundary compact loading={!!(!effectiveKey || stagesLoading || itemsLoading)} skeleton={(
      <DesignerOverviewSkeleton />
    )}>{null}</PageLoadingBoundary>;
  }

  if (items.length === 0) {
    return <PageLoadingBoundary compact loading={!!(!effectiveKey || stagesLoading || itemsLoading)} skeleton={(
      <DesignerOverviewSkeleton />
    )}>{(
      <div className="flex-1 flex flex-col items-center justify-center h-full text-dark-text3">
        <ImageIcon className="w-16 h-16 mb-4 opacity-15" />
        <p className="text-base font-medium text-dark-text mb-1">No projects to overview</p>
        <p className="text-sm text-dark-text3">Pipeline items will appear here once added.</p>
      </div>
    )}</PageLoadingBoundary>;
  }

  const totalItems = dateFilteredItems.length;
  const avgProgress = totalItems > 0 ? Math.round(dateFilteredItems.reduce((sum, it) => sum + progressOf(it), 0) / totalItems) : 0;

  return <PageLoadingBoundary compact loading={!!(!effectiveKey || stagesLoading || itemsLoading)} skeleton={(
      <DesignerOverviewSkeleton />
    )}>{(
    <div className="h-full flex flex-col overflow-y-auto lg:overflow-hidden p-4 md:p-6">
      {/* Header + stat pills */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <PanelTitle className="text-xl font-bold text-dark-text tracking-tight flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-dark-accent" />
            <span className="bg-gradient-to-r from-dark-accent to-purple-500 bg-clip-text text-transparent">Project Overview</span>
          </PanelTitle>
          <p className="text-xs text-dark-text3 mt-0.5">Status over time · due dates · drag each project's progress — one window, no scrolling.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatPill label="Total" value={totalItems} color="#6366f1" />
          <StatPill label="Done" value={statusCounts.Done} color={STATUS_HEX.Done} />
          <StatPill label="Working" value={statusCounts["Working on it"]} color={STATUS_HEX["Working on it"]} />
          <StatPill label="Stuck" value={statusCounts.Stuck} color={STATUS_HEX.Stuck} />
          <StatPill label="Avg %" value={avgProgress} color="#a855f7" />
        </div>
      </div>

      {/* Top row: Task Status Over Time + Tasks by Due Date */}
      <div className="shrink-0 grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4 lg:h-[48%]">
        {/* Task Status Over Time */}
        <div className="rounded-xl border border-dark-border2 bg-dark-bg2/40 backdrop-blur-md p-3 flex flex-col min-h-[250px] overflow-hidden">
          <PanelHeader icon={BarChart3} title="Task Status Over Time" accent={PANEL_ACCENT.chart} />
          <div className="flex-1 min-h-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart layout="vertical" data={chartData} margin={{ top: 4, right: 16, left: 4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.15} horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: "#94a3b8" }} />
                <YAxis type="category" dataKey="month" width={70} tick={{ fontSize: 10, fill: "#94a3b8" }} />
                <Tooltip cursor={{ fill: "#94a3b820" }} content={<ChartTooltip />} />
                {STATUS_LEVELS.map((s) => (
                  <Bar key={s} dataKey={s} stackId="a" fill={STATUS_HEX[s]} hide={hidden.has(s)} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          {/* Clickable legend (filters chart + lanes) */}
          <div className="shrink-0 flex items-center flex-wrap gap-3 pt-2">
            {STATUS_LEVELS.map((s) => (
              <button
                key={s}
                onClick={() => toggleStatus(s)}
                className={`flex items-center gap-1.5 text-[10px] font-medium transition-opacity ${hidden.has(s) ? "opacity-40 line-through" : ""}`}
                title="Click to filter"
              >
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: STATUS_HEX[s] }} />
                <span className="text-dark-text2">
                  {s} ({statusCounts[s]})
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Tasks by Due Date */}
        <div className="rounded-xl border border-dark-border2 bg-dark-bg2/40 backdrop-blur-md p-3 flex flex-col min-h-[250px] overflow-hidden">
          <PanelHeader
            icon={CalendarDays}
            title="Tasks by Due Date"
            accent={PANEL_ACCENT.calendar}
            right={
              <>
                {selectedDate && (
                  <button
                    onClick={() => setSelectedDate(null)}
                    className="px-2 py-1 text-[10px] font-bold rounded-full border transition-opacity hover:opacity-80 flex items-center gap-1"
                    style={{ background: "#e2445c1f", color: "#e2445c", borderColor: "#e2445c59" }}
                    title="Clear date filter"
                  >
                    <RotateCcw className="w-2.5 h-2.5" /> {selectedDate.slice(5)}
                  </button>
                )}
                <button
                  onClick={() => setCalendarDate(new Date())}
                  className="px-2.5 py-1 text-[10px] font-bold rounded-full border border-dark-border2 bg-dark-bg3/60 hover:bg-dark-bg3 text-dark-text2 transition-colors"
                  title="Jump to today"
                >
                  Today
                </button>
                <div className="flex items-center gap-0.5">
                  <button onClick={() => setCalendarDate(new Date(calYear, calMonth - 1))} className="p-1 rounded-md hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-colors">
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-[11px] font-bold text-dark-text w-[92px] text-center">{monthName}</span>
                  <button onClick={() => setCalendarDate(new Date(calYear, calMonth + 1))} className="p-1 rounded-md hover:bg-dark-bg3 text-dark-text3 hover:text-dark-text transition-colors">
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </>
            }
          />

          <div className="shrink-0 grid grid-cols-7 gap-px bg-dark-border2/30 rounded-t-md p-px mb-0.5">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => (
              <div key={d} className="text-center text-[9px] font-bold text-dark-text3 uppercase py-0.5 bg-dark-bg2/80">
                {d}
              </div>
            ))}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-7 gap-px bg-dark-border2/30 p-px rounded-b-md">
            {Array.from({ length: firstDayOfWeek }).map((_, i) => (
              <div key={`e-${i}`} className="bg-dark-bg2/40 min-h-[38px]" />
            ))}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const dk = dayKey(day);
              const dayItems = dueMap.get(dk) || [];
              const todayActive = isToday(day);
              const isSelected = selectedDate === dk;
              return (
                <div
                  key={day}
                  onClick={() => setSelectedDate(isSelected ? null : dk)}
                  className={`p-1 min-h-[38px] flex flex-col justify-between transition-all cursor-pointer ${
                    isSelected
                      ? "bg-dark-accent/20 ring-2 ring-dark-accent shadow-md z-10 rounded"
                      : "bg-dark-bg2/80 hover:bg-dark-bg3/60"
                  }`}
                  title={`Click to filter Overview by ${dk}`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-[9px] font-bold inline-block px-1 rounded ${
                        isSelected
                          ? "bg-dark-accent text-white font-extrabold"
                          : todayActive
                          ? "bg-dark-accent/80 text-white font-extrabold shadow-sm"
                          : "text-dark-text3"
                      }`}
                    >
                      {day}
                    </span>
                    {dayItems.length > 0 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-dark-accent" />
                    )}
                  </div>
                  <div className="space-y-0.5 mt-0.5 min-h-[16px]">
                    {dayItems.slice(0, 1).map((it) => (
                      <div
                        key={it.id}
                        className="text-[8px] leading-tight font-semibold px-1 py-0.5 rounded text-white truncate shadow-xs"
                        style={{ background: STATUS_HEX[getEffectiveStatus(it)] }}
                        title={`${it.image_label || "Untitled"} (${getEffectiveStatus(it)})`}
                      >
                        {it.image_label || "Untitled"}
                      </div>
                    ))}
                    {dayItems.length > 1 && (
                      <div className="text-[7px] text-dark-text3 font-bold px-0.5">
                        +{dayItems.length - 1} more
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom: de-timed Gantt = draggable progress lanes */}
      <div className="flex-1 lg:min-h-0 rounded-xl border border-dark-border2 bg-dark-bg2/40 backdrop-blur-md p-4 flex flex-col overflow-hidden">
        <PanelHeader
          icon={GripHorizontal}
          title="Project Progress"
          accent={PANEL_ACCENT.progress}
          right={
            <>
              <span className="hidden sm:inline text-[10px] text-dark-text3">drag to update — the whole team sees it</span>
              <span
                className="px-2.5 py-1 rounded-full border text-[10px] font-bold whitespace-nowrap"
                style={{ background: `${PANEL_ACCENT.progress}1f`, color: PANEL_ACCENT.progress, borderColor: `${PANEL_ACCENT.progress}59` }}
              >
                AVG {avgProgress}%
              </span>
            </>
          }
        />
        <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 min-h-0">
          {visibleItems.map((item) => {
            const progress = progressOf(item);
            const status = getEffectiveStatus(item);
            const cfg = STATUS_CONFIG[status];
            return (
              <div key={item.id} className="group flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-dark-bg3/40 transition-colors">
                <div className="w-8 h-8 rounded-lg overflow-hidden bg-dark-bg3 shrink-0 border border-dark-border/50">
                  <SafeImage src={item.image_url} alt={item.image_label || ""} className="w-full h-full object-cover" />
                </div>
                <div className="min-w-0 w-28 shrink-0">
                  <p className="text-xs font-semibold text-dark-text truncate" title={item.image_label}>
                    {item.image_label || "Untitled"}
                  </p>
                  <span className="text-[9px] text-dark-text3">Row #{item.sheet_row_id ?? "—"}</span>
                </div>
                <div className="w-24 shrink-0">
                  <StatusPill status={status} onChange={(s) => onStatus(item.id, s)} />
                </div>
                <div className="flex-1 flex items-center gap-2 min-w-0">
                  <div className="flex-1 relative">
                    <div className="h-6 w-full rounded-md bg-dark-bg3 overflow-hidden">
                      <div
                        className="h-full rounded-md transition-all duration-200 flex items-center justify-end pr-1.5"
                        style={{ width: `${progress}%`, background: cfg.bg }}
                      >
                        {progress >= 18 && <span className="text-[9px] font-bold" style={{ color: cfg.fg }}>{progress}%</span>}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={progress}
                      onChange={(e) => onProgress(item, parseInt(e.target.value, 10))}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-grab active:cursor-grabbing"
                      title="Drag to set progress"
                    />
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={progress}
                      onChange={(e) => onProgress(item, parseInt(e.target.value, 10))}
                      className="w-11 text-center text-xs font-bold text-dark-text bg-dark-bg3 border border-dark-border2 rounded-md py-1 focus:outline-none focus:ring-1 focus:ring-dark-accent [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <span className="text-[10px] text-dark-text3 font-medium">%</span>
                  </div>
                </div>
              </div>
            );
          })}
          {visibleItems.length === 0 && (
            <div className="h-full flex items-center justify-center text-xs text-dark-text3">All statuses hidden — click a legend chip to show them.</div>
          )}
        </div>
      </div>
    </div>
  )}</PageLoadingBoundary>;
}

function DesignerOverviewSkeleton() {
  return (
    <PageSkeleton name="Project Overview" className="!min-h-0">
      <div className="space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><SkBlock width={200} height={24} /><div className="flex gap-2">{[0, 1, 2, 3, 4].map(index => <SkBlock key={index} width={62} height={28} />)}</div></div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <SkChart type="bar" height={250} />
          <div className="space-y-3 rounded-md border border-dark-border p-3"><SkBlock width={140} height={15} /><div className="grid grid-cols-7 gap-1">{Array.from({ length: 35 }, (_, day) => <SkBlock key={day} width="100%" height={35} />)}</div></div>
        </div>
        <div className="space-y-4 rounded-md border border-dark-border p-4"><SkBlock width={150} height={15} />{[0, 1, 2, 3].map(row => <div key={row} className="flex items-center gap-5"><SkBlock width={130} height={12} /><SkBlock width={`${55 + row * 7}%`} height={22} /></div>)}</div>
      </div>
    </PageSkeleton>
  );
}
