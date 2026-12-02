import { useMemo } from "react";

type DataRow = Record<string, unknown>;

const numericValue = (raw: unknown) => {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const negative = /^\(.*\)$/.test(value);
  const cleaned = value.replace(/[,$%£€₹\s]/g, "").replace(/[()]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? (negative ? -parsed : parsed) : null;
};

const formatValue = (header: string, sample: string, value: number) => {
  if (/%/.test(sample) || /(percent|percentage)/i.test(header)) return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value)}%`;
  if (/[$£€₹]/.test(sample) || /(amount|cost|price|revenue|sales|total|paid|rate)/i.test(header)) return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
};

export function SmartKpiGrid({ headers, rows, enabled = true, maxItems = 4, compactWidth = false, className = "" }: { headers: string[]; rows: DataRow[]; enabled?: boolean; maxItems?: number; compactWidth?: boolean; className?: string }) {
  const kpis = useMemo(() => !enabled ? [] : headers.flatMap(header => {
    if (/\b(id|number|no\.?|phone|zip|postal|tracking|order)\b/i.test(header)) return [];
    const nonEmpty = rows.map(row => row[header]).filter(value => String(value ?? "").trim());
    const numbers = nonEmpty.map(numericValue).filter((value): value is number => value !== null);
    if (!numbers.length || numbers.length / Math.max(1, nonEmpty.length) < 0.8) return [];
    const total = numbers.reduce((sum, value) => sum + value, 0);
    return [{ header, total, average: total / numbers.length, count: numbers.length, sample: String(nonEmpty[0] ?? "") }];
  }).slice(0, Math.max(0, maxItems)), [enabled, headers, maxItems, rows]);

  if (!kpis.length) return null;
  return <div className={`${compactWidth ? "flex max-w-full flex-wrap items-stretch gap-3" : "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3"} ${className}`}>{kpis.map(kpi => {
    const total = formatValue(kpi.header, kpi.sample, kpi.total);
    const average = formatValue(kpi.header, kpi.sample, kpi.average);
    return <div key={kpi.header} className={`card relative grid min-h-[118px] min-w-0 grid-rows-[auto_1fr_auto] gap-2 overflow-hidden border-indigo-500/15 bg-gradient-to-br from-indigo-500/[0.08] via-dark-bg2 to-dark-bg2 p-4 shadow-sm ${compactWidth ? "w-fit min-w-[230px] max-w-[320px] flex-1 basis-[230px]" : ""}`}>
      <span className="absolute right-3 top-3 h-1.5 w-1.5 rounded-full bg-indigo-400/70" />
      <div title={kpi.header} className="min-w-0 truncate pr-5 text-[9px] font-bold uppercase tracking-[0.14em] text-indigo-300/90">{kpi.header}</div>
      <div title={total} className="min-w-0 self-center break-words text-[clamp(1.3rem,2vw,1.7rem)] font-bold leading-tight tabular-nums text-dark-text">{total}</div>
      <div title={`Average ${average} · ${kpi.count} values`} className="min-w-0 truncate border-t border-dark-border/60 pt-2 text-[10px] text-dark-text3">Average <span className="font-semibold text-dark-text2">{average}</span> · {kpi.count} values</div>
    </div>;
  })}</div>;
}
