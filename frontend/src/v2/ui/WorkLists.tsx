import { AlertTriangle, Archive, Eye, Gem, PackageSearch, PackageX, PhoneCall, Rocket, ShieldAlert, Truck, type LucideIcon } from "lucide-react";

export interface WorkList {
  key: string;
  label: string;
  hint: string;
  tone: string;
  count: number;
  value: number;
  value_label: string;
}

const ICON: Record<string, LucideIcon> = { launch: Rocket, running_out: AlertTriangle, hidden_gems: Gem, seen_not_bought: Eye, dead_stock: Archive, call_vendor: PhoneCall, waiting_vendor: Truck, to_pick: PackageSearch, out_of_stock: PackageX, rf_review: ShieldAlert };
const TONE: Record<string, { tile: string; ring: string; bar: string }> = {
  indigo: { tile: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300", ring: "ring-indigo-500", bar: "bg-indigo-500" },
  red: { tile: "bg-red-500/10 text-red-600 dark:text-red-300", ring: "ring-red-500", bar: "bg-red-500" },
  emerald: { tile: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300", ring: "ring-emerald-500", bar: "bg-emerald-500" },
  amber: { tile: "bg-amber-500/10 text-amber-600 dark:text-amber-300", ring: "ring-amber-500", bar: "bg-amber-500" },
  slate: { tile: "bg-slate-500/10 text-slate-600 dark:text-slate-300", ring: "ring-slate-500", bar: "bg-slate-500" },
};
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

/** The page's work lists as cards: what to act on today. Click one to see only those records. */
export function WorkLists({ lists, value, onChange, compact }: { lists: WorkList[]; value: string; onChange: (key: string) => void; compact?: boolean }) {
  return (
    <div className={`grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 ${compact ? "gap-2" : "gap-3"}`}>
      {lists.map((l) => {
        const Icon = ICON[l.key] ?? Gem;
        const tone = TONE[l.tone] ?? TONE.slate;
        const on = value === l.key;
        // Compact: one slim row per card (icon, name, count); the hint and the money are in the tooltip.
        if (compact) {
          return (
            <button
              key={l.key}
              type="button"
              onClick={() => onChange(on ? "" : l.key)}
              aria-pressed={on}
              title={`${l.hint}${l.value > 0 ? ` · ${money.format(l.value)} ${l.value_label}` : ""}`}
              className={`group relative flex items-center gap-2.5 overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 px-3 py-2 text-left shadow-sm transition-all hover:shadow-md ${on ? `ring-2 ${tone.ring}` : ""}`}
            >
              <span className={`absolute inset-y-0 left-0 w-1 ${tone.bar} ${on ? "opacity-100" : "opacity-50 group-hover:opacity-100"}`} />
              <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${tone.tile}`}><Icon size={15} /></span>
              <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-dark-text">{l.label}</span>
              <span className="text-xl font-bold tabular-nums leading-none text-dark-text">{l.count.toLocaleString()}</span>
            </button>
          );
        }
        return (
          <button
            key={l.key}
            type="button"
            onClick={() => onChange(on ? "" : l.key)}
            aria-pressed={on}
            className={`group relative overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md ${on ? `ring-2 ${tone.ring}` : ""}`}
          >
            <span className={`absolute inset-x-0 top-0 h-1 ${tone.bar} ${on ? "opacity-100" : "opacity-40 group-hover:opacity-100"}`} />
            <div className="flex items-start justify-between gap-2">
              <span className={`grid h-9 w-9 place-items-center rounded-xl ${tone.tile}`}>
                <Icon size={18} />
              </span>
              <span className="text-3xl font-bold tabular-nums tracking-tight text-dark-text">{l.count.toLocaleString()}</span>
            </div>
            <div className="mt-3 text-[15px] font-semibold text-dark-text">{l.label}</div>
            <div className="mt-0.5 text-[15px] leading-snug text-dark-text3">{l.hint}</div>
            {l.value > 0 && (
              <div className="mt-2 text-[15px] font-semibold text-dark-text2">
                {money.format(l.value)} <span className="font-normal text-dark-text3">{l.value_label}</span>
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}
