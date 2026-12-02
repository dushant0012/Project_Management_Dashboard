import React, { useMemo } from "react";
import { DollarSign, Hash, Percent, TrendingUp } from "lucide-react";

interface CustomPageKpiGridProps {
  columns: string[];
  rows: Record<string, any>[];
  className?: string;
}

const parseNumericValue = (raw: unknown): number | null => {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const negative = /^\(.*\)$/.test(value) || /^-/.test(value);
  const cleaned = value.replace(/[,$%£€₹\s]/g, "").replace(/[()]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? (negative && parsed > 0 ? -parsed : parsed) : null;
};

const formatValue = (header: string, sample: string, value: number): string => {
  const isPercent = /%/.test(sample) || /(percent|percentage|rate|margin|roi)/i.test(header);
  if (isPercent) {
    return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value)}%`;
  }
  const isCurrency = /[$£€₹]/.test(sample) || /(amount|cost|price|revenue|sales|total|paid|rate|fee|budget)/i.test(header);
  if (isCurrency) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
};

export const CustomPageKpiGrid: React.FC<CustomPageKpiGridProps> = ({ columns, rows, className = "" }) => {
  const kpis = useMemo(() => {
    if (!columns?.length || !rows?.length) return [];
    return columns.map(header => {
      const nonEmpty = rows.map(r => r[header]).filter(val => val !== undefined && val !== null && String(val).trim() !== "");
      const sample = String(nonEmpty[0] ?? "");
      const numbers = nonEmpty.map(parseNumericValue).filter((val): val is number => val !== null);
      const total = numbers.reduce((sum, n) => sum + n, 0);
      const average = numbers.length ? total / numbers.length : 0;
      const count = numbers.length;
      const isPercent = /%/.test(sample) || /(percent|percentage|rate|margin|roi)/i.test(header);
      const isCurrency = /[$£€₹]/.test(sample) || /(amount|cost|price|revenue|sales|total|paid|rate|fee|budget)/i.test(header);

      return {
        header,
        total,
        average,
        count,
        sample,
        isPercent,
        isCurrency,
      };
    });
  }, [columns, rows]);

  if (!kpis.length) return null;

  return (
    <div className={`grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3 ${className}`}>
      {kpis.map(kpi => {
        const formattedTotal = formatValue(kpi.header, kpi.sample, kpi.total);
        const formattedAvg = formatValue(kpi.header, kpi.sample, kpi.average);

        return (
          <div
            key={kpi.header}
            className="card relative grid min-h-[110px] min-w-0 grid-rows-[auto_1fr_auto] gap-2 overflow-hidden rounded-xl border border-indigo-500/20 bg-gradient-to-br from-indigo-500/[0.08] via-dark-bg2 to-dark-bg2 p-4 shadow-sm backdrop-blur-sm transition-all hover:border-indigo-500/40"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-indigo-300/90 truncate">
                {kpi.isCurrency ? (
                  <DollarSign size={13} className="text-emerald-400 shrink-0" />
                ) : kpi.isPercent ? (
                  <Percent size={13} className="text-sky-400 shrink-0" />
                ) : (
                  <Hash size={13} className="text-indigo-400 shrink-0" />
                )}
                <span className="truncate">{kpi.header}</span>
              </span>
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-400/70 shrink-0" />
            </div>

            <div
             
              className="min-w-0 self-center break-words text-[clamp(1.25rem,1.8vw,1.65rem)] font-bold leading-tight tabular-nums text-dark-text"
            >
              {formattedTotal}
            </div>

            <div
             
              className="min-w-0 truncate border-t border-dark-border/60 pt-2 text-[10px] text-dark-text3"
            >
              Average <span className="font-semibold text-dark-text2">{formattedAvg}</span> · {kpi.count} entries
            </div>
          </div>
        );
      })}
    </div>
  );
};

