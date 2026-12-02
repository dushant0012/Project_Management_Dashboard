import { useContext } from "react";
import { MarketingFiltersContext } from "../marketingFilters";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import { AlertOctagon, ArrowDownRight, ArrowUpRight, FileCheck2 } from "lucide-react";
import { METRICS, fmtCompact, fmtInt, useConsoleData, type MetricKey, type Row, type Totals } from "./shared";
import { GOOD, POOR } from "./InspectionReports";

interface Perf { totals: Totals; previous_totals: Totals | null; daily: (Row & { date: string })[] }
interface Issues { rows: { severity: string; items: number }[] }
interface Pages { summary: { indexed: number; inspected: number } }

// Overview headline: last-28-day KPIs with sparklines + indexing / error health. Every card opens its report.
export default function KpiStrip({ site, go }: { site: string; go: (view: never) => void }) {
  const marketing = useContext(MarketingFiltersContext);
  const q = `site=${encodeURIComponent(site)}`;
  const perf = useConsoleData<Perf>(`/seo-console/performance?${q}&type=web&range=28d`);
  const issues = useConsoleData<Issues>(`/seo-console/issues?${q}`);
  const pages = useConsoleData<Pages>(`/seo-console/pages?${q}&limit=1`);
  const open = go as (view: string) => void;
  const errors = issues.data?.rows.filter(r => r.severity === "error").reduce((a, r) => a + r.items, 0);

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {(Object.keys(METRICS) as MetricKey[]).map(k => {
        const m = METRICS[k];
        const cur = perf.data?.totals[k];
        const prev = perf.data?.previous_totals?.[k];
        const pct = cur !== undefined && prev ? ((cur - prev) / prev) * 100 : null;
        const good = pct !== null && (k === "position" ? pct < 0 : pct > 0);
        return (
          <button key={k} type="button" onClick={() => open("search")}
            className="group relative cursor-pointer overflow-hidden rounded-md border border-dark-border bg-dark-bg2 p-4 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-dark-border2 hover:shadow-md">
            <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: m.color }} />
            <div className="text-xs text-dark-text2">{m.label.replace(/^(Total|Average) /, "").replace(/^\w/, c => c.toUpperCase())}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[24px] font-semibold tabular-nums tracking-tight text-dark-text">
                {cur === undefined ? "—" : k === "clicks" || k === "impressions" ? fmtCompact(cur) : m.fmt(cur)}
              </span>
              {pct !== null && (
                <span className={`inline-flex items-center rounded-full px-1.5 text-[11px] font-medium tabular-nums ${
                  good ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-red-500/10 text-red-600 dark:text-red-400"}`}>
                  {pct >= 0 ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}{Math.abs(pct).toFixed(1)}%
                </span>
              )}
            </div>
            <div className="mt-2 h-9">
              {perf.data && (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={perf.data.daily} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
                    <defs>
                      <linearGradient id={`kpi-${k}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={m.color} stopOpacity={0.25} />
                        <stop offset="100%" stopColor={m.color} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <Area dataKey={k} stroke={m.color} strokeWidth={1.5} fill={`url(#kpi-${k})`} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="text-[10px] text-dark-text3">{marketing ? `${marketing.start} to ${marketing.end} vs previous` : "Last 28 days vs previous"}</div>
          </button>
        );
      })}
      <HealthCard label="Indexed pages" icon={<FileCheck2 size={16} />} color={GOOD} onClick={() => open("pages")}
        value={pages.data ? fmtInt(pages.data.summary.indexed) : "—"}
        sub={pages.data ? `of ${fmtInt(pages.data.summary.inspected)} inspected` : ""} />
      <HealthCard label="Errors to fix" icon={<AlertOctagon size={16} />} color={POOR} onClick={() => open("issues")}
        value={errors === undefined ? "—" : fmtInt(errors)} sub="Open issues report" />
    </div>
  );
}

function HealthCard({ label, value, sub, icon, color, onClick }: {
  label: string; value: string; sub: string; icon: React.ReactNode; color: string; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick}
      className="relative cursor-pointer overflow-hidden rounded-md border border-dark-border bg-dark-bg2 p-4 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-dark-border2 hover:shadow-md">
      <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: color }} />
      <div className="flex items-center justify-between text-xs text-dark-text2">
        {label}
        <span className="grid h-7 w-7 place-items-center rounded-full" style={{ color, background: `${color}1a` }}>{icon}</span>
      </div>
      <div className="mt-1 text-[24px] font-semibold tabular-nums tracking-tight text-dark-text">{value}</div>
      <div className="mt-3 text-[11px] text-dark-text3">{sub}</div>
    </button>
  );
}
