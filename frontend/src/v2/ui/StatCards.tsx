import type { FieldType } from "../types";
import { formatValue } from "./format";

export interface Stat {
  label: string;
  value: number | null;
  type: FieldType;
  hint?: string;
}

/** Headline numbers for what's shown: one quiet strip, big figures. */
export function StatCards({ stats, compact }: { stats: Stat[]; compact?: boolean }) {
  return (
    <div className={compact ? "flex w-fit max-w-full overflow-x-auto rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm" : "grid grid-cols-2 divide-dark-border overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-sm md:grid-cols-3 xl:grid-cols-6 xl:divide-x"}>
      {stats.map((s) => (
        <div key={s.label} className={compact ? "flex shrink-0 items-baseline justify-between gap-6 whitespace-nowrap border-r border-dark-border px-4 py-2 last:border-r-0" : "px-5 py-4"} title={s.hint}>
          <div className="text-[13px] font-semibold uppercase tracking-wider text-dark-text3">{s.label}</div>
          <div className={`${compact ? "" : "mt-1.5 "}text-2xl font-bold tabular-nums tracking-tight text-dark-text`}>{formatValue(s.type, s.value, { compact: true })}</div>
        </div>
      ))}
    </div>
  );
}
