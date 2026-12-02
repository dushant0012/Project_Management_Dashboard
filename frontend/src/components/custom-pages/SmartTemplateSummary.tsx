import { Activity, Database, Sigma } from "lucide-react";
import type { SmartTemplateProfile } from "../../lib/customPagePresentationDefaults";

type SmartTemplateSummaryProps = {
  totalRows: number;
  headers: string[];
  rows: Array<Record<string, string>>;
  profile: SmartTemplateProfile;
};

const parseNumber = (value: unknown) => {
  const cleaned = String(value ?? "").replace(/[$,%x\s,]/gi, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
};

const formatMetric = (value: number, type: string) => {
  if (type === "currency") {
    return value.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 0 : 2 });
  }
  if (type === "percentage") return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
  return value.toLocaleString(undefined, { maximumFractionDigits: Number.isInteger(value) ? 0 : 2 });
};

export function SmartTemplateSummary({ totalRows, headers, rows, profile }: SmartTemplateSummaryProps) {
  const metrics = profile.numericColumns
    .filter(header => headers.includes(header))
    .map(header => {
      const values = rows.map(row => parseNumber(row[header])).filter((value): value is number => value !== null);
      const type = profile.numericColumnTypes[header] || "number";
      const average = type === "percentage";
      const value = values.length ? values.reduce((sum, item) => sum + item, 0) / (average ? values.length : 1) : 0;
      return { header, value, type, sampleCount: values.length, average };
    })
    .filter(metric => metric.sampleCount > 0)
    .slice(0, 3);

  return (
    <section aria-label="Data summary" className="mb-4 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
      <article className="relative overflow-hidden rounded-xl border border-indigo-500/25 bg-dark-bg2 px-4 py-3.5 shadow-sm">
        <span className="absolute inset-y-0 left-0 w-1 bg-indigo-500" aria-hidden />
        <div className="flex items-center justify-between gap-3"><span className="text-[11px] font-semibold text-dark-text2">Records</span><Database size={15} className="text-indigo-400" /></div>
        <div className="mt-2 text-xl font-bold tracking-tight text-dark-text tabular-nums">{totalRows.toLocaleString()}</div>
        <p className="mt-1 text-[10px] text-dark-text3">Matching the current filters</p>
      </article>
      {metrics.map((metric, index) => (
        <article key={metric.header} className="relative overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3.5 shadow-sm">
          <span className={`absolute inset-y-0 left-0 w-1 ${index === 0 ? "bg-violet-500" : index === 1 ? "bg-sky-500" : "bg-emerald-500"}`} aria-hidden />
          <div className="flex items-center justify-between gap-3"><span className="truncate text-[11px] font-semibold text-dark-text2" title={metric.header}>{metric.header}</span>{metric.average ? <Activity size={15} className="text-sky-400" /> : <Sigma size={15} className="text-violet-400" />}</div>
          <div className="mt-2 truncate text-xl font-bold tracking-tight text-dark-text tabular-nums" title={formatMetric(metric.value, metric.type)}>{formatMetric(metric.value, metric.type)}</div>
          <p className="mt-1 text-[10px] text-dark-text3">{metric.average ? "Average" : "Total"} across {metric.sampleCount.toLocaleString()} loaded rows</p>
        </article>
      ))}
      {!metrics.length && (
        <article className="rounded-xl border border-dashed border-dark-border bg-dark-bg/50 px-4 py-3.5 sm:col-span-1 xl:col-span-3">
          <div className="text-[11px] font-semibold text-dark-text2">{headers.length.toLocaleString()} available fields</div>
          <p className="mt-1 text-[10px] leading-4 text-dark-text3">Numeric KPI cards will appear automatically when this source returns measurable values.</p>
        </article>
      )}
    </section>
  );
}
