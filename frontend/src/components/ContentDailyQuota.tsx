import { PageLoadingBoundary } from "./ui/PageLoadingBoundary";
import PageSkeleton from "./ui/PageSkeleton";
import { SkBlock } from "./ui/SkeletonPrimitives";
import { RefreshCw } from "lucide-react";

export interface QuotaItem {
  type: string;
  target: number;
  daily_target?: number;
  done: number;
  remaining: number;
  pct: number;
}

export interface DailyQuotaData {
  date: string;
  date_from?: string;
  date_to?: string;
  period_days?: number;
  preferred_date?: string;
  using_fallback_date?: boolean;
  employee: string | null;
  employees: string[];
  items: QuotaItem[];
  blog_history?: { date: string; done: number; target: number }[];
  totals: { target: number; done: number; remaining: number; pct: number };
}

interface Props {
  data: DailyQuotaData | null;
  loading?: boolean;
  employee: string;
  onEmployeeChange: (name: string) => void;
  quotaDate: string;
  quotaStartDate: string;
  quotaRange: "today" | "7d" | "selected";
  onQuotaRangeChange: (range: "today" | "7d" | "selected") => void;
}

const DEFAULT_ITEMS: QuotaItem[] = [
  { type: "Blogs", target: 10, done: 0, remaining: 10, pct: 0 },
  { type: "Product", target: 45, done: 0, remaining: 45, pct: 0 },
  { type: "Meta Description", target: 45, done: 0, remaining: 45, pct: 0 },
];

const TYPE_ACCENT: Record<string, string> = {
  Blogs: "from-indigo-500/20 to-indigo-500/5 border-indigo-500/30 text-indigo-300",
  Product: "from-violet-500/20 to-violet-500/5 border-violet-500/30 text-violet-300",
  "Meta Description": "from-cyan-500/20 to-cyan-500/5 border-cyan-500/30 text-cyan-300",
};

function barColor(pct: number): string {
  if (pct >= 100) return "bg-emerald-500";
  if (pct >= 60) return "bg-indigo-500";
  if (pct >= 30) return "bg-amber-500";
  return "bg-red-500/80";
}

function fmtDate(iso: string): string {
  return new Date(iso + "T12:00:00").toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function ContentDailyQuota({
  data,
  loading,
  employee,
  onEmployeeChange,
  quotaDate,
  quotaStartDate,
  quotaRange,
  onQuotaRangeChange,
}: Props) {
  const author = employee || data?.employee || "";
  const items = data?.items?.length ? data.items : DEFAULT_ITEMS;
  const totals = data?.totals ?? {
    target: 100,
    done: 0,
    remaining: 100,
    pct: 0,
  };
  const employees = data?.employees ?? [];
  const countDate = data?.date || quotaDate;
  const countStartDate = data?.date_from || quotaStartDate;
  const countEndDate = data?.date_to || quotaDate;
  const periodDays = data?.period_days || 1;
  const isRange = countStartDate !== countEndDate;
  const showFallbackNote =
    data?.using_fallback_date && data.preferred_date && data.date !== data.preferred_date;
  const quotaOptions = [
    { key: "today", label: "Today" },
    { key: "7d", label: "7d" },
    { key: "selected", label: "Range" },
  ] as const;

  return (
    <div className="card mb-3 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="text-xs font-semibold text-dark-text">Daily quota</div>
            <div className="inline-flex rounded-lg border border-dark-border bg-dark-bg3/50 p-0.5">
              {quotaOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => onQuotaRangeChange(option.key)}
                  className={`px-2 py-0.5 text-[10px] font-semibold rounded-md transition-colors ${
                    quotaRange === option.key
                      ? "bg-indigo-500/80 text-white"
                      : "text-white hover:text-white hover:bg-dark-bg2"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div className="text-[10px] text-dark-text3">
            {isRange ? `${fmtDate(countStartDate)} - ${fmtDate(countEndDate)}` : fmtDate(countDate)} - per author
            {showFallbackNote && (
              <span className="text-amber-400/90 ml-1">
                (no rows on {fmtDate(data.preferred_date!)} - showing {fmtDate(data.date)})
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={author}
            onChange={(e) => onEmployeeChange(e.target.value)}
            className="input-field h-9 min-w-[140px] text-xs"
            disabled={loading && !employees.length}
          >
            {!author && <option value="">Select author</option>}
            {employees.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {loading && data && <span role="status" aria-live="polite" aria-busy="true" className="inline-flex items-center gap-1 text-xs text-dark-text3"><RefreshCw size={14} /> Updating quotas…</span>}
        </div>
      </div>

      <PageLoadingBoundary loading={Boolean(loading && !data)} compact skeleton={<PageSkeleton name="content quotas"><div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{[0, 1, 2].map(item => <div key={item} className="space-y-2 rounded-lg border border-dark-border p-2.5"><SkBlock width="65%" height={10} /><SkBlock width="45%" height={24} /><SkBlock width="100%" height={6} /></div>)}</div><div className="mt-2 flex justify-between border-t border-dark-border pt-2"><SkBlock width={90} height={10} /><SkBlock width={150} height={10} /></div></PageSkeleton>}>{!author ? (
        <div className="text-[11px] text-dark-text3 py-4 text-center">
          No authors in content data yet - sync sheet first
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-2">
            {items.map((item) => {
              const accent = TYPE_ACCENT[item.type] || "from-dark-bg3 to-dark-bg3 border-dark-border text-dark-text2";
              const over = item.done > item.target;
              return (
                <div
                  key={item.type}
                  className={`rounded-lg border bg-gradient-to-br p-2.5 ${accent}`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wide opacity-90">
                      {item.type}
                    </span>
                    <span className="text-[9px] text-dark-text3">
                      target {periodDays > 1 ? `${item.target}/${periodDays}d` : `${item.daily_target || item.target}/day`}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xl font-bold tabular-nums">{item.done}</span>
                    <span className="text-[10px] text-dark-text3">done</span>
                    <span className="text-[10px] text-dark-text3 mx-0.5">-</span>
                    <span className={`text-xs font-semibold tabular-nums ${over ? "text-emerald-400" : "text-amber-300"}`}>
                      {over ? 0 : item.remaining}
                    </span>
                    <span className="text-[10px] text-dark-text3">left</span>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-dark-bg/80 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${barColor(item.pct)}`}
                      style={{ width: `${Math.min(item.pct, 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-dark-border/60 text-[10px]">
            <span className="text-dark-text3">
              <span className="text-dark-text font-medium">{author}</span> - overall
            </span>
            <span className="tabular-nums text-dark-text2">
              <span className="font-semibold text-dark-text">{totals.done}</span>
              <span className="text-dark-text3"> / {totals.target} done</span>
              <span className="text-dark-text3 mx-1">-</span>
              <span className="font-semibold text-amber-300">{totals.remaining}</span>
              <span className="text-dark-text3"> remaining</span>
            </span>
          </div>
        </>
      )}</PageLoadingBoundary>
    </div>
  );
}
