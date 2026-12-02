import type { ReactNode } from "react";
import { Link2, Shield } from "lucide-react";

export type ConnectionCard = {
  name: string;
  type: string;
  icon: ReactNode;
  description: string;
  usedIn: string[];
  details: { label: string; value: string }[];
};

export function ConnectionDiagnostics({ cards, description }: { cards: ConnectionCard[]; description: string }) {
  return <div className="space-y-4">
    <div className="flex items-start gap-3 rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4">
      <Shield size={16} className="mt-0.5 shrink-0 text-indigo-400" />
      <div><h2 className="text-xs font-semibold tracking-wide text-indigo-400">Connection Diagnostics</h2><p className="mt-0.5 text-[11px] text-dark-text3">{description}</p></div>
    </div>
    <div className="flex items-center gap-2 text-xs text-dark-text3"><Link2 size={14} className="text-indigo-400" />{cards.length} data sources</div>
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{cards.map(card => <article key={card.name} className="rounded-xl border border-dark-border bg-dark-bg2 p-5 transition-colors hover:border-indigo-500/30">
      <div className="mb-4 flex items-start gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-indigo-500/20 bg-indigo-500/10 text-indigo-400">{card.icon}</span><div><h3 className="text-sm font-bold text-dark-text">{card.name}</h3><p className="text-[11px] text-dark-text3">{card.type}</p></div></div>
      <p className="mb-4 text-xs leading-relaxed text-dark-text3">{card.description}</p>
      <div className="mb-4"><div className="mb-2 text-[11px] uppercase tracking-wider text-dark-text3">Used in</div><div className="flex flex-wrap gap-1.5">{card.usedIn.map(item => <span key={item} className="rounded-md border border-dark-border bg-dark-bg3 px-2 py-1 text-[11px] text-dark-text2">{item}</span>)}</div></div>
      <dl className="space-y-2 border-t border-dark-border/40 pt-3 text-xs">{card.details.map(detail => <div key={detail.label} className="flex items-start justify-between gap-3"><dt className="text-dark-text3">{detail.label}:</dt><dd className="break-words text-right font-semibold text-dark-text2">{detail.value}</dd></div>)}</dl>
    </article>)}</div>
  </div>;
}
