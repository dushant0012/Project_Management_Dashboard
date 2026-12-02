import { useEffect, useRef, useState } from "react";
import { pickDeskApi, PickDeskError, type ImportResult, type LinePreview, type NewLine, type PickLine } from "../../lib/pickDeskApi";
import { Modal } from "../panel/Modal";
import ImportPanel from "./ImportPanel";
import SheetMigrationPanel from "./SheetMigrationPanel";
import { SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import { BUTTON, BUTTON_PRIMARY, FIELD } from "./ui";

export type AddTab = "csv" | "paste" | "type";

type Props = {
  initialTab?: AddTab;
  onImported: (result: ImportResult) => void;
  channels: string[];
  onAdd: (body: NewLine) => Promise<PickLine>;
  onSheetLoaded?: () => void;
  onNotify: (text: string, tone?: "info" | "error") => void;
  onClose: () => void;
};

const TABS: { id: AddTab; label: string }[] = [
  { id: "csv", label: "CSV file" },
  { id: "paste", label: "Paste rows" },
  { id: "type", label: "Type it in" },
];

const LABEL = "mb-1 block text-[10px] font-semibold uppercase tracking-wide text-dark-text3";

const HELP: Record<AddTab, string> = {
  csv: "Use this for lines that did not come from Shopify, or to catch up after downtime: a Shopify or ShipStation export, or a CSV download of the old sheet's Pick List or Pickups tab. Check the preview, then add.",
  paste: "Copy rows from the old sheet (or any list with a SKU and an order number) and paste them here. Columns are found from what is in them, and you can change any of them before adding.",
  type: "For one line at a time, like a phone order or a fix. Press Enter to add it; the order number and channel stay so you can add the next line of the same order.",
};

/** Add / Import dialog: CSV file, Paste rows, Type it in. Built on the shared Modal so it looks and behaves like the other dialogs. */
export default function AddLinesDialog({ initialTab = "type", onImported, channels, onAdd, onSheetLoaded, onNotify, onClose }: Props) {
  const [tab, setTab] = useState<AddTab>(initialTab);
  const [sku, setSku] = useState("");
  const [order, setOrder] = useState("");
  const [channel, setChannel] = useState("SHOPIFY");
  const [qty, setQty] = useState("1");
  const [rack, setRack] = useState("");
  const [section, setSection] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string; duplicate?: boolean } | null>(null);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<LinePreview | null>(null);
  const [added, setAdded] = useState(0);
  const skuRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (tab !== "type") return;
    const t = window.setTimeout(() => skuRef.current?.focus(), 80); // after the dialog has taken focus itself
    return () => window.clearTimeout(t);
  }, [tab]);

  // Show where the line will go as it is typed (the server runs the real rules).
  useEffect(() => {
    if (!sku.trim()) { setPreview(null); return; }
    let live = true;
    const t = window.setTimeout(() => {
      pickDeskApi.preview({ sku, order: order.trim() || "0", channel, section: section || null, rack, qty })
        .then(p => { if (live) setPreview(order.trim() ? p : { ...p, duplicate_of: null }); })
        .catch(() => { if (live) setPreview(null); });
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [sku, order, channel, section, rack, qty]);

  async function submit(force = false) {
    if (busy) return;
    if (!sku.trim()) { setError({ message: "Add a SKU.", field: "sku" }); skuRef.current?.focus(); return; }
    if (!order.trim()) { setError({ message: "Add an order number.", field: "order" }); return; }
    setBusy(true); setError(null);
    try {
      const line = await onAdd({ sku: sku.trim(), order: order.trim(), channel: channel.trim(), qty, rack, section: section || null, notes,
        ...(force ? { force_duplicate: true, reason } : {}) });
      onNotify(`Added ${line.sku} to ${SECTION_META[line.section].label}.`);
      setAdded(n => n + 1);
      // Order # and channel stay for orders with several lines; the cursor goes back to SKU.
      setSku(""); setQty("1"); setRack(""); setSection(""); setNotes(""); setReason(""); setPreview(null);
      skuRef.current?.focus();
    } catch (e) {
      const err = e as PickDeskError;
      setError({ message: err.message, field: err.field, duplicate: err.code === "duplicate" });
    } finally { setBusy(false); }
  }

  const bad = (field: string) => error?.field === field ? "!border-red-500" : "";
  const where = preview && <>
    Goes to <strong className={SECTION_META[preview.section].text}>{SECTION_META[preview.section].label}</strong>
    {preview.style && <> · style <span className="font-mono">{preview.style}</span></>}
    {preview.vendor_code && <> · vendor <span className="font-mono">{preview.vendor_code}</span></>}
    {preview.rack && <> · rack <span className="font-mono">{preview.rack}</span>{preview.rack_source === "memory" ? " from memory" : preview.rack_source === "sku" ? " from the SKU" : ""}</>}
    {preview.is_closeout && <> · <span className="font-semibold text-rose-600 dark:text-rose-300">Closeout</span></>}
    {preview.is_exchange && <> · <span className="font-semibold text-amber-600 dark:text-amber-300">Exchange</span></>}
  </>;

  return <Modal workspace formDialog busy={busy || sheetBusy} width={1760} height="100%" onClose={onClose} ariaLabel="Add or import lines"
    title="Add lines" subtitle="Add lines that did not come from Shopify, or catch up after downtime"
    toolbar={<div className="px-5 pb-1 pt-3">
      <div role="tablist" aria-label="How to add lines" className="inline-flex rounded-md border border-dark-border bg-dark-bg3 p-0.5">
        {TABS.map(t => <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} disabled={sheetBusy} onClick={() => setTab(t.id)}
          className={`cursor-pointer rounded px-4 py-1.5 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent ${tab === t.id ? "bg-dark-bg2 text-dark-text shadow-sm" : "text-dark-text3 hover:text-dark-text"}`}>{t.label}</button>)}
      </div>
    </div>}>
    <p className="mx-5 mt-3 rounded-md border border-dark-border bg-dark-bg3/40 px-3 py-2 text-xs leading-relaxed text-dark-text2">{HELP[tab]}</p>
    {tab !== "type" ? <ImportPanel key={tab} mode={tab} channels={channels} onImported={onImported} onClose={onClose}
      alternateSourceBusy={sheetBusy}
      alternateSource={tab === "csv" && onSheetLoaded && <SheetMigrationPanel notify={onNotify} onLoaded={onSheetLoaded} onBusyChange={setSheetBusy} />}
    /> : <>
      <form className="space-y-3 px-5 py-4" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-12">
          <div className="col-span-2 sm:col-span-4"><label className={LABEL} htmlFor="pd-sku">SKU</label>
            <input id="pd-sku" ref={skuRef} value={sku} onChange={e => setSku(e.target.value)} placeholder="1447-Sage-6" autoComplete="off" spellCheck={false}
              aria-invalid={error?.field === "sku" || undefined} className={`${FIELD} w-full font-mono ${bad("sku")}`} /></div>
          <div className="sm:col-span-2"><label className={LABEL} htmlFor="pd-order">Order #</label>
            <input id="pd-order" value={order} onChange={e => setOrder(e.target.value)} placeholder="244051" autoComplete="off"
              aria-invalid={error?.field === "order" || undefined} className={`${FIELD} w-full font-mono ${bad("order")}`} /></div>
          <div className="sm:col-span-2"><label className={LABEL} htmlFor="pd-channel">Channel</label>
            <input id="pd-channel" list="pd-channels" value={channel} onChange={e => setChannel(e.target.value.toUpperCase())} className={`${FIELD} w-full uppercase`} />
            <datalist id="pd-channels">{channels.map(c => <option key={c} value={c} />)}</datalist></div>
          <div className="sm:col-span-1"><label className={LABEL} htmlFor="pd-qty">Qty</label>
            <input id="pd-qty" type="number" min={1} max={99} value={qty} onChange={e => setQty(e.target.value)} aria-invalid={error?.field === "qty" || undefined} className={`${FIELD} w-full ${bad("qty")}`} /></div>
          <div className="sm:col-span-2"><label className={LABEL} htmlFor="pd-rack">Rack</label>
            <input id="pd-rack" value={rack} onChange={e => setRack(e.target.value)} placeholder="Fills from style" autoComplete="off" aria-invalid={error?.field === "rack" || undefined} className={`${FIELD} w-full font-mono ${bad("rack")}`} /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-[14rem_1fr]">
          <div><label className={LABEL} htmlFor="pd-section">Section</label>
            <select id="pd-section" value={section} onChange={e => setSection(e.target.value)} className={`${FIELD} w-full cursor-pointer`}>
              <option value="">Decide from SKU</option>
              {SECTION_ORDER.map(s => <option key={s} value={s}>{SECTION_META[s].label}</option>)}
            </select></div>
          <div><label className={LABEL} htmlFor="pd-notes">Notes</label>
            <input id="pd-notes" value={notes} maxLength={500} onChange={e => setNotes(e.target.value)} placeholder="Optional" className={`${FIELD} w-full`} /></div>
        </div>
        <p className="min-h-[18px] text-xs text-dark-text2" aria-live="polite">{where || "Type a SKU to see where it goes."}</p>
        {preview?.duplicate_of && !error?.duplicate && <p className="text-xs text-amber-700 dark:text-amber-300">This SKU is already on the board for this order.</p>}
        {error && <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          <p>{error.message}</p>
          {error.duplicate && <div className="mt-2 flex flex-wrap items-center gap-2">
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="Why add it again? (required)" aria-label="Reason for adding a duplicate" className={`${FIELD} min-w-[14rem] flex-1`} />
            <button type="button" disabled={busy || !reason.trim()} onClick={() => void submit(true)} className={BUTTON}>Add anyway</button>
          </div>}
        </div>}
      </form>
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-dark-border bg-dark-bg2 px-5 py-3">
        <p className="text-[11px] text-dark-text3">Order # and channel stay filled after each add.{added > 0 && ` ${added} added this time.`}</p>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={BUTTON}>Done</button>
          <button type="button" disabled={busy} onClick={() => void submit()} className={BUTTON_PRIMARY}>{busy ? "Adding…" : "Add line"}</button>
        </div>
      </div>
    </>}
  </Modal>;
}
