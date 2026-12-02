import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import PageSkeleton from "./ui/PageSkeleton";
import { SkBlock, SkKpiTile } from "./ui/SkeletonPrimitives";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import {
  AlertCircle,
  BarChart2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Megaphone,
  Package,
  PenTool,
  Search,
  Shield,
  Users,
} from "lucide-react";

type DepartmentKey = "all" | "product" | "marketing" | "seo" | "content";
type TaskType = "blog" | "campaign" | "audit" | "research" | "spec" | "task";

interface ReportReview {
  score: number;
  grade?: string | null;
  recommendation?: string | null;
}

interface ReportTask {
  id: string;
  title: string;
  type: TaskType;
  status?: string;
  completion_pct: number;
  assigned_on?: string;
  due_on?: string;
  link?: string | null;
  review?: ReportReview | null;
}

interface EmployeeTotals {
  reviewed_count: number;
  avg_score: number;
  avg_grade?: string | null;
  posted: number;
  changed: number;
  pending: number;
  recommendations: Record<string, number>;
  top_recommendation?: string | null;
  subscores_avg: Record<string, number>;
  top_issues: string[];
  top_audits: string[];
}

interface ReportEmployee {
  id: string;
  name: string;
  role: string;
  totals: EmployeeTotals;
  tasks: ReportTask[];
}

interface CategorySummary {
  category: string;
  total: number;
  posted: number;
  changed: number;
  pending: number;
  reviewed: number;
}

interface DaySummary {
  date: string;
  total: number;
  posted: number;
  changed: number;
  pending: number;
  reviewed: number;
  categories: CategorySummary[];
}

interface ReportSummary {
  total: number;
  posted: number;
  changed: number;
  pending: number;
  reviewed: number;
  days: DaySummary[];
}

const DEPARTMENTS: { key: DepartmentKey; label: string; icon: any; color: string }[] = [
  { key: "all", label: "All", icon: Users, color: "#10b981" },
  { key: "content", label: "Blog", icon: PenTool, color: "#a78bfa" },
  { key: "seo", label: "SEO", icon: Search, color: "#06b6d4" },
  { key: "product", label: "Product", icon: Package, color: "#6366f1" },
  { key: "marketing", label: "Marketing", icon: Megaphone, color: "#ec4899" },
];

function recommendationColor(rec: string | null | undefined) {
  const r = (rec || "").toLowerCase();
  if (r === "approve") return "text-emerald-400";
  if (r === "revise") return "text-amber-400";
  if (r === "reject") return "text-red-400";
  return "text-dark-text2";
}

function scoreColor(score: number) {
  if (score >= 80) return "#22c55e";
  if (score >= 60) return "#f59e0b";
  return "#ef4444";
}

function completionPct(done: number, total: number) {
  return total ? Math.round((done / total) * 100) : 0;
}

function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatDateLabel(date: string) {
  if (!date) return "";
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function monthLabel(date: Date) {
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="card flex flex-col items-center justify-center py-14 text-dark-text3">
      <Users size={32} className="mb-3 opacity-30" />
      <p className="text-xs font-semibold text-dark-text2 mb-1">Nothing to show</p>
      <p className="text-xs">{message}</p>
    </div>
  );
}

function LoadingRows({ compact }: { compact: boolean }) {
  return (
    <PageSkeleton name="employee reports" className="!min-h-0">
      <div className="space-y-3">
        {[0, 1, 2].map(row => (
          <div key={row} className={`grid grid-cols-1 rounded-lg border border-dark-border bg-dark-bg2 ${compact ? "" : "xl:grid-cols-[minmax(300px,340px)_minmax(0,1fr)]"}`}>
            <div className="space-y-3 p-3">
              <div className="flex items-center gap-3"><SkBlock width={36} height={36} /><div className="flex min-w-0 flex-1 flex-col gap-2"><SkBlock width="80%" height={13} /><SkBlock width="65%" height={9} /></div><SkBlock width={76} height={76} /></div>
              <div className="grid grid-cols-3 gap-2">{[0, 1, 2].map(metric => <SkKpiTile key={metric} height={54} />)}</div>
            </div>
            <div className="space-y-4 border-t border-dark-border p-4 xl:border-l">{[0, 1, 2].map(task => <div key={task} className="space-y-2"><SkBlock width="70%" height={12} /><SkBlock width="90%" height={9} /></div>)}</div>
          </div>
        ))}
      </div>
    </PageSkeleton>
  );
}

interface ReportsProps {
  compact?: boolean;
}

export default function Reports({ compact = false }: ReportsProps) {
  const [dept, setDept] = useState<DepartmentKey>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [selectedPreset, setSelectedPreset] = useState<number | null>(1);
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [employees, setEmployees] = useState<ReportEmployee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    api.getDepartmentReport(dept, dateFrom || undefined, dateTo || undefined)
      .then(res => {
        if (cancelled) return;
        setEmployees((res.employees || []) as ReportEmployee[]);
        setSummary((res.summary || null) as ReportSummary | null);
        setAvailableDates(res.available_dates ?? []);
        
        const nextLatestDate = res.available_dates?.[0] || "";
        if (selectedPreset && nextLatestDate) {
          const targetTo = nextLatestDate;
          const targetFrom = addDays(nextLatestDate, -(selectedPreset - 1));
          if (dateFrom !== targetFrom || dateTo !== targetTo) {
            setDateFrom(targetFrom);
            setDateTo(targetTo);
          }
        } else {
          if (!dateFrom && res.date_from) setDateFrom(res.date_from);
          if (!dateTo && res.date_to) setDateTo(res.date_to);
        }
      })
      .catch(e => {
        if (cancelled) return;
        console.error("[reports]", e);
        setError(e?.message || "Failed to load reports");
        setEmployees([]);
        setSummary(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [dept, dateFrom, dateTo, selectedPreset]);

  const deptMeta = DEPARTMENTS.find(d => d.key === dept)!;
  const latestDate = availableDates[0] || "";
  const earliestDate = availableDates[availableDates.length - 1] || "";
  const validDates = useMemo(() => {
    if (!availableDates.length) return "";
    return `${earliestDate} to ${latestDate}`;
  }, [availableDates]);

  function applyPreset(days: number) {
    if (selectedPreset === days) {
      setSelectedPreset(null);
      setDateFrom("");
      setDateTo("");
    } else {
      setSelectedPreset(days);
      const end = latestDate || new Date().toISOString().slice(0, 10);
      setDateTo(end);
      setDateFrom(addDays(end, -(days - 1)));
    }
  }

  return (
    <div className={compact ? "space-y-3" : "space-y-4"}>
      <div className="card space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-500/15 flex items-center justify-center shrink-0">
              <BarChart2 size={18} className="text-indigo-400" />
            </div>
            <div>
              <h2 className="text-xs font-bold">Reports Dashboard</h2>
              <p className="text-[11px] text-dark-text3 mt-0.5">
                Task workload from pipeline data, with AI review quality where reviews exist
              </p>
            </div>
          </div>

          <div className={compact ? "flex items-center gap-2 flex-wrap w-full" : "flex items-center gap-2 flex-wrap"}>
            <DateRangeInput
              dateFrom={dateFrom}
              dateTo={dateTo}
              onFromChange={(val) => {
                setSelectedPreset(null);
                setDateFrom(val);
              }}
              onToChange={(val) => {
                setSelectedPreset(null);
                setDateTo(val);
              }}
              title={validDates}
              min={earliestDate}
              max={latestDate}
            />
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {DEPARTMENTS.map(d => {
            const Icon = d.icon;
            const active = dept === d.key;
            return (
              <button
                key={d.key}
                type="button"
                onClick={() => {
                  setDept(d.key);
                  if (selectedPreset) {
                    setDateFrom("");
                    setDateTo("");
                  }
                }}
                className={`h-9 px-3 rounded-lg border text-xs font-semibold flex items-center gap-2 transition-colors ${
                  active
                    ? "bg-dark-bg3 text-dark-text border-dark-text3"
                    : "bg-dark-bg2 text-dark-text3 border-dark-border hover:text-dark-text2 hover:border-dark-text3/50"
                }`}
                style={active ? { borderColor: d.color } : undefined}
              >
                <Icon size={14} style={{ color: d.color }} />
                {d.label}
              </button>
            );
          })}
          <div className="h-5 w-px bg-dark-border mx-1 hidden sm:block" />
          {[1, 7, 15, 30, 60].map(days => {
            const active = selectedPreset === days;
            return (
              <button
                key={days}
                type="button"
                onClick={() => applyPreset(days)}
                className={`h-8 px-2.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                  active
                    ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-300 font-bold"
                    : "bg-dark-bg2 text-dark-text3 border-dark-border hover:text-dark-text2 hover:border-dark-text3/50"
                }`}
                title={latestDate ? `Show last ${days} days through ${latestDate}` : `Show last ${days} days`}
              >
                {days === 1 ? "Today" : `Last ${days}d`}
              </button>
            );
          })}
        </div>
      </div>

      {summary && <ReportTotals summary={summary} compact={compact} />}

      {<PageLoadingBoundary compact loading={!!(loading)} skeleton={<LoadingRows compact={compact} />}>{loading ? null : error ? (
        <EmptyState message={error} />
      ) : employees.length === 0 ? (
        <EmptyState
          message={
            summary?.total
              ? "Tasks exist for this range, but no employee rows are available yet."
              : "No tasks found for this department and date range."
          }
        />
      ) : (
        <div className="space-y-3">
          {employees.map(emp => (
            <EmployeeSummaryRow key={emp.id} emp={emp} deptColor={deptMeta.color} compact={compact} />
          ))}
        </div>
      )}</PageLoadingBoundary>}
    </div>
  );
}

function DateRangeInput({
  dateFrom,
  dateTo,
  onFromChange,
  onToChange,
  title,
  min,
  max,
}: {
  dateFrom: string;
  dateTo: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  title: string;
  min: string;
  max: string;
}) {
  const [open, setOpen] = useState(false);
  const [selectingEnd, setSelectingEnd] = useState(Boolean(dateFrom && !dateTo));
  const [viewMonth, setViewMonth] = useState(() => new Date(`${dateFrom || dateTo || max || new Date().toISOString().slice(0, 10)}T00:00:00`));
  const rangeLabel = dateFrom && dateTo
    ? `${formatDateLabel(dateFrom)} - ${formatDateLabel(dateTo)}`
    : dateFrom
      ? `${formatDateLabel(dateFrom)} - Select end`
      : "Select date range";

  function moveMonth(delta: number) {
    setViewMonth(prev => {
      const next = new Date(prev);
      next.setMonth(next.getMonth() + delta);
      return next;
    });
  }

  function selectDay(day: string) {
    if (!dateFrom || !selectingEnd) {
      onFromChange(day);
      onToChange("");
      setSelectingEnd(true);
      return;
    }

    if (day < dateFrom) {
      onFromChange(day);
      onToChange(dateFrom);
    } else {
      onToChange(day);
    }
    setSelectingEnd(false);
    setOpen(false);
  }

  return (
    <div className="relative" title={title || undefined}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="h-9 min-w-[250px] bg-dark-bg2 border border-dark-border rounded-lg px-3 flex items-center gap-2 text-xs text-dark-text2 hover:border-dark-text3/50 hover:bg-dark-bg3 transition-colors"
      >
        <CalendarDays size={14} className="text-indigo-400" />
        <span className="text-[10px] uppercase tracking-wide text-dark-text3">Range</span>
        <span className="font-semibold text-dark-text truncate">{rangeLabel}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-11 z-30 w-[310px] rounded-xl border border-dark-border bg-dark-bg2 shadow-2xl shadow-black/30 p-3">
          <div className="flex items-center justify-between mb-3">
            <button
              type="button"
              onClick={() => moveMonth(-1)}
              className="w-8 h-8 rounded-lg border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2"
            >
              <ChevronLeft size={15} className="mx-auto" />
            </button>
            <div className="text-xs font-bold text-dark-text">{monthLabel(viewMonth)}</div>
            <button
              type="button"
              onClick={() => moveMonth(1)}
              className="w-8 h-8 rounded-lg border border-dark-border bg-dark-bg3 text-dark-text3 hover:text-dark-text2"
            >
              <ChevronRight size={15} className="mx-auto" />
            </button>
          </div>

          <CalendarGrid
            month={viewMonth}
            min={min}
            max={max}
            dateFrom={dateFrom}
            dateTo={dateTo}
            onSelect={selectDay}
          />

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-dark-border pt-3">
            <div className="text-[10px] text-dark-text3">
              {selectingEnd && dateFrom ? "Select end date" : "Select start date"}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onFromChange("");
                  onToChange("");
                  setSelectingEnd(false);
                }}
                className="h-7 px-2 rounded-md text-[11px] text-dark-text3 hover:text-dark-text2"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="h-7 px-3 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-[11px] font-semibold text-indigo-300"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CalendarGrid({
  month,
  min,
  max,
  dateFrom,
  dateTo,
  onSelect,
}: {
  month: Date;
  min: string;
  max: string;
  dateFrom: string;
  dateTo: string;
  onSelect: (date: string) => void;
}) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(first);
  start.setDate(1 - first.getDay());
  const days = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });

  return (
    <div>
      <div className="grid grid-cols-7 gap-1 mb-1">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <div key={`${d}-${i}`} className="h-6 flex items-center justify-center text-[10px] font-semibold text-dark-text3">
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map(day => {
          const value = day.toISOString().slice(0, 10);
          const inMonth = day.getMonth() === month.getMonth();
          const disabled = Boolean((min && value < min) || (max && value > max));
          const isStart = value === dateFrom;
          const isEnd = value === dateTo;
          const inRange = Boolean(dateFrom && dateTo && value > dateFrom && value < dateTo);
          return (
            <button
              key={value}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(value)}
              className={`h-8 rounded-lg text-[11px] font-semibold transition-colors ${
                isStart || isEnd
                  ? "bg-indigo-500 text-white"
                  : inRange
                    ? "bg-indigo-500/15 text-indigo-200"
                    : inMonth
                      ? "text-dark-text2 hover:bg-dark-bg3"
                      : "text-dark-text3/40"
              } disabled:opacity-25 disabled:cursor-not-allowed`}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ReportTotals({ summary, compact = false }: { summary: ReportSummary; compact?: boolean }) {
  const postedPct = completionPct(summary.posted, summary.total);
  return (
    <div className="card">
      <div className={compact ? "grid grid-cols-3 gap-2" : "grid grid-cols-2 md:grid-cols-6 gap-3"}>
        <SummaryKpi label="Tasks" value={summary.total} />
        <SummaryKpi label="Completed" value={`${postedPct}%`} />
        <SummaryKpi label="Completed" value={summary.posted} />
        <SummaryKpi label="Changed" value={summary.changed} />
        <SummaryKpi label="Pending" value={summary.pending} />
        <SummaryKpi label="AI Reviewed" value={summary.reviewed} />
      </div>
    </div>
  );
}

function SummaryKpi({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg bg-dark-bg2 border border-dark-border px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-dark-text3">{label}</div>
      <div className="text-xl font-bold text-dark-text tabular-nums">{value}</div>
    </div>
  );
}

function EmployeeSummaryRow({ emp, deptColor, compact = false }: { emp: ReportEmployee; deptColor: string; compact?: boolean }) {
  const t = emp.totals;
  const initials = emp.name.split(" ").map(n => n[0]).slice(0, 2).join("").toUpperCase();
  const totalRecs = Object.values(t.recommendations).reduce((a, b) => a + b, 0);
  const subscoreEntries = Object.entries(t.subscores_avg || {});
  const color = scoreColor(t.avg_score);
  const hasFindings = t.top_issues && t.top_issues.length > 0;
  const hasAudits = t.top_audits && t.top_audits.length > 0;
  const detailGridClass = hasFindings && hasAudits
    ? "lg:grid-cols-[minmax(280px,1.15fr)_minmax(0,1fr)_minmax(0,1fr)]"
    : hasFindings || hasAudits
      ? "lg:grid-cols-[minmax(300px,1.15fr)_minmax(0,1fr)]"
      : "lg:grid-cols-1";

  if (compact) {
    return (
      <div className="rounded-lg border border-dark-border bg-dark-bg2 overflow-hidden">
        <div className="p-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full flex items-center justify-center text-white text-[11px] font-bold shrink-0" style={{ background: deptColor }}>
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-dark-text truncate">{emp.name}</div>
              <div className="text-[10px] text-dark-text3 truncate">{emp.role}</div>
              <div className="text-[11px] text-dark-text2 mt-1">{emp.tasks.length} tasks / {t.reviewed_count} reviewed</div>
              {t.top_recommendation && (
                <div className="text-[11px] text-dark-text3 mt-1">
                  Rec:{" "}
                  <span className={`font-semibold capitalize ${recommendationColor(t.top_recommendation)}`}>
                    {t.top_recommendation}
                  </span>
                  {totalRecs > 1 && <span> ({t.recommendations[t.top_recommendation]}/{totalRecs})</span>}
                </div>
              )}
            </div>
            <div className="text-right shrink-0">
              <div className="text-xs font-bold leading-none" style={{ color }}>{t.avg_score}</div>
              <div className="text-[9px] text-dark-text3 uppercase mt-0.5">avg</div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 mt-3">
            <MiniMetric label="Completed" value={t.posted} color="#22c55e" />
            <MiniMetric label="Changed" value={t.changed} color="#3b82f6" />
            <MiniMetric label="Pending" value={t.pending} color="#f59e0b" />
          </div>

          {subscoreEntries.length > 0 && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-3 text-[11px]">
              {subscoreEntries.map(([label, val]) => (
                <div key={label} className="flex justify-between gap-2">
                  <span className="text-dark-text3 truncate">{label}</span>
                  <span className="font-semibold tabular-nums text-dark-text2">{val}</span>
                </div>
              ))}
            </div>
          )}
          {subscoreEntries.length === 0 && (
            <div className="text-[11px] text-dark-text3 mt-3">No completed AI score breakdown yet.</div>
          )}
        </div>

        <div className="border-t border-dark-border p-3 space-y-3">
          <TaskPreview tasks={emp.tasks} />
          {hasFindings && (
            <FindingList icon={<AlertCircle size={12} />} title="Top AI Findings" color="text-red-400" items={t.top_issues} />
          )}
          {hasAudits && (
            <FindingList icon={<Shield size={12} />} title="Audit Improvements" color="text-blue-400" items={t.top_audits} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-dark-border bg-dark-bg2 hover:border-dark-text3/40 transition-colors overflow-visible">
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(300px,340px)_minmax(0,1fr)]">
        <div className="p-3 border-b xl:border-b-0 xl:border-r border-dark-border">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full flex items-center justify-center text-white text-[11px] font-bold shrink-0" style={{ background: deptColor }}>
              {initials}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-dark-text truncate">{emp.name}</div>
              <div className="text-[10px] text-dark-text3 truncate">{emp.role}</div>
              <div className="text-[11px] text-dark-text2 mt-1">{emp.tasks.length} tasks / {t.reviewed_count} reviewed</div>
              {t.top_recommendation && (
                <div className="text-[11px] text-dark-text3 mt-1">
                  Rec:{" "}
                  <span className={`font-semibold capitalize ${recommendationColor(t.top_recommendation)}`}>
                    {t.top_recommendation}
                  </span>
                  {totalRecs > 1 && <span> ({t.recommendations[t.top_recommendation]}/{totalRecs})</span>}
                </div>
              )}
            </div>

            <div className="relative w-24 h-24 ml-auto shrink-0">
              <div
                className="w-full h-full rounded-full"
                style={{ background: `conic-gradient(${color} ${t.avg_score}%, #1f2937 ${t.avg_score}% 100%)` }}
              />
              <div className="absolute inset-3 rounded-full bg-dark-bg2 flex flex-col items-center justify-center">
                <div className="text-xl font-bold leading-none" style={{ color }}>{t.avg_score}</div>
                <div className="text-[9px] text-dark-text3 uppercase tracking-wide mt-0.5">
                  avg / 100{t.avg_grade ? ` / ${t.avg_grade}` : ""}
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 mt-3">
              <MiniMetric label="Completed" value={t.posted} color="#22c55e" />
              <MiniMetric label="Changed" value={t.changed} color="#3b82f6" />
              <MiniMetric label="Pending" value={t.pending} color="#f59e0b" />
          </div>

          {subscoreEntries.length > 0 && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-3 text-[11px]">
              {subscoreEntries.map(([label, val]) => (
                <div key={label} className="flex justify-between gap-2">
                  <span className="text-dark-text3 truncate">{label}</span>
                  <span className="font-semibold tabular-nums text-dark-text2">{val}</span>
                </div>
              ))}
            </div>
          )}
          {subscoreEntries.length === 0 && (
            <div className="text-[11px] text-dark-text3 mt-3">No completed AI score breakdown yet.</div>
          )}
        </div>

        <div className={`p-4 grid grid-cols-1 gap-3 items-start min-w-0 overflow-hidden ${detailGridClass}`}>
          <TaskPreview tasks={emp.tasks} />
          {hasFindings && (
            <FindingList icon={<AlertCircle size={12} />} title="Top AI Findings" color="text-red-400" items={t.top_issues} />
          )}
          {hasAudits && (
            <FindingList icon={<Shield size={12} />} title="Audit Improvements" color="text-blue-400" items={t.top_audits} />
          )}
        </div>
      </div>
    </div>
  );
}

function MiniMetric({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="rounded-md bg-dark-bg3 border border-dark-border px-1.5 py-1.5 min-w-0">
      <div className="text-[9px] uppercase tracking-wide text-dark-text3">{label}</div>
      <div className="text-xs font-bold tabular-nums" style={{ color }}>{value}</div>
    </div>
  );
}

function TaskPreview({ tasks }: { tasks: ReportTask[] }) {
  return (
    <div className="h-full flex flex-col min-h-0 min-w-0">
      <h4 className="text-[10px] font-bold uppercase tracking-wide mb-2 text-dark-text3">Tasks</h4>
      {tasks.length > 0 ? (
        <ul className="space-y-1.5 text-[11px] max-h-64 overflow-y-auto pr-1">
          {tasks.map(task => (
            <li key={task.id} className="rounded-md bg-dark-bg3 border border-dark-border px-2 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-dark-text2 truncate">{task.title}</span>
                <span className="text-[9px] uppercase text-dark-text3 shrink-0">{task.status || "Pending"}</span>
              </div>
              {task.review ? (
                <div className="text-[10px] text-dark-text3 mt-0.5">
                  AI score {task.review.score}/100
                  {task.review.grade ? ` / ${task.review.grade}` : ""}
                  {task.review.recommendation ? ` / ${task.review.recommendation}` : ""}
                </div>
              ) : (
                <div className="text-[10px] text-dark-text3 mt-0.5">No AI review yet</div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[11px] text-dark-text3">No tasks in this range.</p>
      )}
    </div>
  );
}

function FindingList({
  icon,
  title,
  color,
  items,
}: {
  icon: React.ReactNode;
  title: string;
  color: string;
  items: string[];
}) {
  return (
    <div className="min-w-0 overflow-hidden">
      <h4 className={`text-[10px] font-bold uppercase tracking-wide mb-2 flex items-center gap-1.5 min-w-0 ${color}`}>
        <span className="shrink-0">{icon}</span>
        <span className="min-w-0 break-words">{title}</span>
      </h4>
      {items && items.length > 0 ? (
        <ul className="space-y-1 text-[11px]">
          {items.slice(0, 3).map((msg, i) => (
            <li key={i} className="flex gap-2 leading-snug">
              <span className={`${color} shrink-0`}>-</span>
              <span className="text-dark-text2 whitespace-normal break-words">{msg}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[11px] text-dark-text3">No repeated findings yet.</p>
      )}
    </div>
  );
}
