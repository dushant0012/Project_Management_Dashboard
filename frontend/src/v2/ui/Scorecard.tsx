/** The team's headline numbers: where we are now against the target. */
import { Target } from "lucide-react";

export interface ScoreItem {
  label: string;
  now: string;
  target: string;
  note?: string;
}

export function Scorecard({ items }: { items: ScoreItem[] }) {
  if (!items.length) return null;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {items.map((s) => (
        <div key={s.label} className="rounded-2xl border border-dark-border bg-dark-bg2 p-4 shadow-sm" title={s.note}>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-dark-text3">{s.label}</div>
          <div className="mt-1.5 text-2xl font-bold tracking-tight text-dark-text">{s.now}</div>
          <div className="mt-1.5 flex items-center gap-1 text-[12px] font-medium text-emerald-700 dark:text-emerald-300">
            <Target size={12} /> {s.target}
          </div>
          {s.note && <div className="mt-1 line-clamp-2 text-[11px] leading-snug text-dark-text3">{s.note}</div>}
        </div>
      ))}
    </div>
  );
}
