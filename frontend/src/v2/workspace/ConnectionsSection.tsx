/**
 * Connections: where the page's numbers come from and whether each feed works.
 * Status only; anything to fix goes to the page's Tasks.
 */
import { CheckCircle2, ChevronDown, CircleHelp, RefreshCw, XCircle } from "lucide-react";
import { useState } from "react";
import { useGetConnectionsQuery, type ConnectionCard, type ConnectionStatus } from "../api/v2Api";

const STATUS: Record<ConnectionStatus, { label: string; text: string; dot: string; ring: string }> = {
  ok: { label: "Working", text: "text-emerald-700 dark:text-emerald-300", dot: "bg-emerald-500", ring: "ring-emerald-500/20" },
  stale: { label: "Old data", text: "text-amber-700 dark:text-amber-300", dot: "bg-amber-500", ring: "ring-amber-500/20" },
  error: { label: "Not working", text: "text-red-700 dark:text-red-300", dot: "bg-red-500", ring: "ring-red-500/25" },
  not_connected: { label: "Not set up", text: "text-slate-600 dark:text-slate-300", dot: "bg-slate-400", ring: "ring-slate-400/20" },
  sample: { label: "Sample", text: "text-violet-700 dark:text-violet-300", dot: "bg-violet-500", ring: "ring-violet-500/20" },
};

function ago(iso: string | null): string {
  if (!iso) return "never";
  const t = new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z").getTime();
  if (Number.isNaN(t)) return iso;
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

export function ConnectionsSection({ page }: { page: string }) {
  const { data, isFetching, isError, refetch } = useGetConnectionsQuery(page);
  if (isError) return <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-6 text-center text-[15px] text-dark-text">Couldn't check the connections. <button type="button" onClick={() => refetch()} className="font-semibold text-dark-accent underline">Try again</button></div>;
  if (!data) return <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-10 text-center text-[15px] text-dark-text3">Checking connections…</div>;
  const cards = data.connections;
  const order: ConnectionStatus[] = ["error", "not_connected", "stale", "sample", "ok"];
  const counts = order.map((s) => [s, cards.filter((c) => c.status === s).length] as const).filter(([, n]) => n);

  return (
    <div className="space-y-4">
      {/* One strip: health at a glance */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-2 min-w-[160px] flex-1 overflow-hidden rounded-full bg-dark-bg3">
          {order.flatMap((s) => cards.filter((c) => c.status === s)).map((c) => <span key={c.key} className={`h-full ${STATUS[c.status].dot}`} style={{ width: `${100 / cards.length}%` }} title={`${c.name}: ${STATUS[c.status].label}`} />)}
        </div>
        {counts.map(([s, n]) => <span key={s} className={`text-[15px] font-semibold ${STATUS[s].text}`}>{n} {STATUS[s].label.toLowerCase()}</span>)}
        <span className="text-[15px] text-dark-text3">· checked {ago(data.checked_at)}</span>
        <button type="button" onClick={() => refetch()} title="Check again" aria-label="Check again" className="grid h-8 w-8 place-items-center rounded-lg border border-dark-border bg-dark-bg2 text-dark-text3 hover:text-dark-text">
          <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-dark-border bg-dark-bg2">
        {cards.map((c) => <Row key={c.key} card={c} />)}
      </div>

      <div className="rounded-xl border border-dark-border bg-dark-bg2 px-4 py-3">
        <div className="mb-2 text-[13px] font-bold uppercase tracking-wide text-dark-text3">Safety</div>
        <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {data.checks.map((ch) => (
            <div key={ch.key} className="flex items-start gap-2 text-[15px]" title={ch.detail}>
              {ch.ok === true ? <CheckCircle2 size={14} className="mt-px shrink-0 text-emerald-500" /> : ch.ok === false ? <XCircle size={14} className="mt-px shrink-0 text-red-500" /> : <CircleHelp size={14} className="mt-px shrink-0 text-amber-500" />}
              <span className="text-dark-text2">{ch.label}{ch.ok !== true && <span className="text-dark-text3"> · {ch.detail}</span>}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Row({ card }: { card: ConnectionCard }) {
  const [open, setOpen] = useState(card.status === "error");
  const s = STATUS[card.status] ?? STATUS.not_connected;
  const hasMore = card.needs.length > 0 || card.stores.length > 0 || Boolean(card.message);
  return (
    <div className="border-t border-dark-border/70 first:border-t-0">
      <button type="button" onClick={() => hasMore && setOpen((o) => !o)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left hover:bg-dark-bg3/40 sm:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_110px_90px_auto]">
        <span className={`h-2.5 w-2.5 rounded-full ring-4 ${s.dot} ${s.ring}`} />
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold text-dark-text">{card.name}</span>
          <span className="block truncate text-[13px] text-dark-text3">{card.used_for}</span>
        </span>
        <span className="hidden truncate text-[15px] text-dark-text3 sm:block">{card.kind}</span>
        <span className="hidden text-[15px] text-dark-text2 sm:block">{ago(card.last_success_at)}</span>
        <span className="hidden text-right text-[15px] tabular-nums text-dark-text2 sm:block">{card.records == null ? "–" : card.records.toLocaleString()}</span>
        <span className={`flex items-center gap-1 text-[15px] font-semibold ${s.text}`}>{s.label}{hasMore && <ChevronDown size={13} className={`text-dark-text3 transition-transform ${open ? "rotate-180" : ""}`} />}</span>
      </button>
      {open && hasMore && (
        <div className="space-y-2 bg-dark-bg/40 px-4 pb-3 pl-10 text-[15px]">
          {card.message && <p className={card.status === "error" ? "text-red-600 dark:text-red-300" : "text-dark-text2"}>{card.message}</p>}
          {card.stores.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {card.stores.map((st) => (
                <span key={st.store} title={st.message} className="inline-flex items-center gap-1.5 rounded-md border border-dark-border bg-dark-bg2 px-2 py-0.5 font-semibold text-dark-text2">
                  <span className={`h-1.5 w-1.5 rounded-full ${STATUS[st.status].dot}`} />{st.store}
                  {st.status !== "ok" && <span className="font-normal text-dark-text3">{st.message}</span>}
                </span>
              ))}
            </div>
          )}
          {card.needs.length > 0 && (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {card.needs.map((n) => <span key={n.label} className="inline-flex items-center gap-1 text-dark-text2">{n.ok ? <CheckCircle2 size={12} className="text-emerald-500" /> : <XCircle size={12} className="text-red-500" />}{n.label}</span>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
