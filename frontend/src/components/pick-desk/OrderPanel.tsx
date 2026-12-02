import { PopupHeader } from "../ui/PopupHeader";
import { useEffect, useState } from "react";
import { History, Printer, X } from "lucide-react";
import { pickDeskApi, type LineEvent, type PickLine } from "../../lib/pickDeskApi";
import { SECTION_META, statusLabel } from "../../lib/pickDeskModel";
import { BUTTON, MONO, PILL } from "./ui";

const who = (actor: string) => actor.startsWith("user:") ? `User ${actor.slice(5)}` : actor === "shopify-webhook" ? "Shopify" : actor;
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
const describe = (e: LineEvent) =>
  e.action === "updated" && e.field ? `${e.field}: ${e.old_value || "empty"} → ${e.new_value || "empty"}`
    : e.action === "created" ? `added to ${e.new_value || "the board"}`
      : e.action === "forced_duplicate" ? `added as a duplicate (${e.new_value})`
        : e.action.replace(/-/g, " ");

function History_({ lineId }: { lineId: string }) {
  const [events, setEvents] = useState<LineEvent[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    pickDeskApi.events(lineId).then(r => { if (live) setEvents(r.events); }).catch(e => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [lineId]);
  if (err) return <p role="alert" className="mt-1 text-[11px] text-red-600 dark:text-red-300">{err}</p>;
  if (!events) return <p className="mt-1 text-[11px] text-dark-text3">Loading history…</p>;
  return <ol className="mt-1.5 space-y-1 border-l border-dark-border pl-3">
    {events.map(e => <li key={e.id} className="text-[11px] leading-snug text-dark-text2">
      <span className="font-semibold text-dark-text">{who(e.actor)}</span> · {describe(e)} <span className="text-dark-text3">· {when(e.at)}</span>
    </li>)}
  </ol>;
}

type Props = { orderRef: string; refreshKey: string; onClose: () => void; onSlip: (orderRef: string) => void };

/** Side panel: every line of one order, with each line's change history. */
export default function OrderPanel({ orderRef, refreshKey, onClose, onSlip }: Props) {
  const [lines, setLines] = useState<PickLine[] | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    pickDeskApi.orderLines(orderRef).then(r => { if (live) { setLines(r.lines); setErr(""); } })
      .catch(e => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [orderRef, refreshKey]);

  return <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Order ${orderRef}`}>
    <button type="button" aria-label="Close order panel" onClick={onClose} className="absolute inset-0 cursor-default bg-black/40" />
    <aside className="relative flex h-full w-full max-w-md flex-col border-l border-dark-border bg-dark-bg2 shadow-xl">
      <PopupHeader crumbs="Pick desk" kind={<span className="tm-pillbtn">Order</span>} title={<h2 className={`tm-ttl ${MONO}`}>{orderRef}</h2>} review={{ kind: "pick_order", label: "Pick order" }} actions={<>
          <button type="button" onClick={() => onSlip(orderRef)} title="Print a slip for this order" className={BUTTON}><Printer size={13} aria-hidden />Order slip</button>
          <button type="button" onClick={onClose} aria-label="Close" className="cursor-pointer rounded p-1.5 text-dark-text2 hover:bg-dark-bg3 focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"><X size={16} aria-hidden /></button>
      </>} />
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
        {err && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{err}</p>}
        {!lines && !err && <p className="text-xs text-dark-text2">Loading order…</p>}
        {lines?.length === 0 && <p className="text-xs text-dark-text2">No lines on the board for this order.</p>}
        {lines?.map(line => {
          const meta = SECTION_META[line.section];
          return <article key={line.id} className={`rounded-md border border-dark-border bg-dark-bg p-3 ${line.finished ? "opacity-70" : ""}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`${MONO} text-xs font-bold`}>{line.sku}</span>
              <span className="text-xs text-dark-text3">×{line.qty}</span>
              <span className={`${PILL} ${meta.chip}`}>{meta.label}</span>
              <span className={`${PILL} border-dark-border2 text-dark-text2`}>{statusLabel(line.section, line.status)}</span>
              {line.is_exchange && <span className={`${PILL} border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300`}>EXC</span>}
              {line.is_closeout && <span className={`${PILL} border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300`}>Closeout</span>}
              {line.removed_after_pick && <span className={`${PILL} border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-300`}>Removed after pick</span>}
            </div>
            <p className="mt-1 text-[11px] text-dark-text2">
              {line.section === "pickup" ? `Vendor ${line.vendor_code}${line.vendor_conf ? ` · Conf. ${line.vendor_conf}` : ""}` : line.rack ? `Rack ${line.rack}` : "No rack yet"} · {line.channel}
            </p>
            {line.notes && <p className="mt-1 text-xs text-dark-text">{line.notes}</p>}
            <button type="button" onClick={() => setOpen(open === line.id ? null : line.id)} aria-expanded={open === line.id}
              className="mt-2 inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-dark-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">
              <History size={12} aria-hidden />{open === line.id ? "Hide history" : "History"}
            </button>
            {open === line.id && <History_ lineId={line.id} />}
          </article>;
        })}
      </div>
    </aside>
  </div>;
}
