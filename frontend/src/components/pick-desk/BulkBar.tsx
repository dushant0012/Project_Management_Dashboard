import { useState } from "react";
import { Check, PackageX, Trash2, X } from "lucide-react";
import type { Section } from "../../lib/pickDeskApi";
import { SECTION_META, SECTION_ORDER } from "../../lib/pickDeskModel";
import { BUTTON, FIELD } from "./ui";

type Props = {
  count: number;
  onAction: (action: "picked" | "oos" | "move" | "archive", section?: Section) => Promise<void> | void;
  onClear: () => void;
};

/** Appears when any line is selected (Lead and Owner). One action changes every selected line or none. */
export default function BulkBar({ count, onAction, onClear }: Props) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function run(action: Parameters<Props["onAction"]>[0], section?: Section) {
    setBusy(true);
    try { await onAction(action, section); } finally { setBusy(false); setConfirming(false); }
  }
  return <div role="region" aria-label="Bulk actions"
    className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-indigo-200 bg-indigo-50/60 px-3 py-2 dark:border-indigo-500/30 dark:bg-indigo-500/10">
    <span className="mr-1 text-xs font-semibold tabular-nums text-indigo-700 dark:text-indigo-300">{count} {count === 1 ? "line" : "lines"} selected</span>
    <button type="button" disabled={busy} onClick={() => void run("picked")} className={BUTTON}><Check size={13} aria-hidden />Mark picked</button>
    <button type="button" disabled={busy} onClick={() => void run("oos")} className={BUTTON}><PackageX size={13} aria-hidden />Mark OOS</button>
    <label className="sr-only" htmlFor="pd-bulk-move">Move selected lines to a section</label>
    <select id="pd-bulk-move" disabled={busy} value="" onChange={e => { if (e.target.value) void run("move", e.target.value as Section); }} className={`${FIELD} cursor-pointer`}>
      <option value="">Move to…</option>
      {SECTION_ORDER.map(s => <option key={s} value={s}>{SECTION_META[s].label}</option>)}
    </select>
    {confirming
      ? <span className="inline-flex items-center gap-2 text-xs"><span>Remove {count} {count === 1 ? "line" : "lines"}?</span>
        <button type="button" disabled={busy} onClick={() => void run("archive")} className={`${BUTTON} !border-red-400/60 !text-red-700 dark:!text-red-300`}>Yes, remove</button>
        <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={BUTTON}>Cancel</button></span>
      : <button type="button" disabled={busy} onClick={() => setConfirming(true)} className={BUTTON}><Trash2 size={13} aria-hidden />Remove</button>}
    <button type="button" disabled={busy} onClick={onClear} className={`${BUTTON} !border-transparent`}><X size={12} aria-hidden />Clear</button>
    {busy && <span role="status" className="text-xs text-dark-text2">Saving…</span>}
  </div>;
}
