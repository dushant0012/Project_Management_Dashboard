import { useEffect, useRef, useState } from "react";
import { Check, ClipboardList, Loader2, X } from "lucide-react";
import { ORDER_QUEUES, orderManagementApi, type OrderPreview } from "./orderManagementApi";

interface Props {
  onClose: () => void;
  onSuccess: (id: string) => void;
  initialPage: { id: string; title: string; sources: Array<{ sheet_url: string }> };
}

/** Reconnect an existing page without replacing its saved team work. */
export function OrderConnectionModal({ onClose, onSuccess, initialPage }: Props) {
  const originalUrl = initialPage?.sources[0]?.sheet_url || "";
  const [sheetUrl, setSheetUrl] = useState(originalUrl);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => previous?.focus();
  }, []);

  const validate = async () => {
    setBusy(true); setError(""); setPreview(null);
    try { setPreview(await orderManagementApi.preview(sheetUrl.trim())); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "The workbook could not be checked."); }
    finally { setBusy(false); }
  };

  const save = async () => {
    if (!preview || busy) return;
    setBusy(true); setError("");
    try {
      const result = (await orderManagementApi.connect(initialPage.id, sheetUrl.trim(), originalUrl)).page;
      onSuccess(result.id);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Order page could not be saved.");
    } finally { setBusy(false); }
  };

  return <div className="tdo-dialog-scrim fixed inset-0 z-[10050] flex items-center justify-center bg-black/60 p-4" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="order-builder-title" aria-busy={busy}
      className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 text-dark-text shadow-xl"
      onKeyDown={event => {
        if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); }
        if (event.key !== "Tab") return;
        const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') || []);
        const first = controls[0]; const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <header className="flex items-center gap-3 border-b border-dark-border p-5">
        <ClipboardList size={21} className="text-indigo-400" />
        <h2 id="order-builder-title" className="flex-1 text-lg font-semibold">Google Sheet connection</h2>
        <button ref={closeButton} type="button" onClick={onClose} disabled={busy} aria-label="Close Order setup" className="rounded p-2 hover:bg-dark-bg3 focus-visible:outline focus-visible:outline-2"><X size={18} /></button>
      </header>
      <form className="space-y-5 overflow-y-auto p-5" onSubmit={event => { event.preventDefault(); void (preview ? save() : validate()); }}>
        <label className="block text-sm">Google Sheet URL
          <input type="url" required autoComplete="off" value={sheetUrl} disabled={busy} onChange={event => { setSheetUrl(event.target.value); setPreview(null); setError(""); }} placeholder="https://docs.google.com/spreadsheets/d/.../edit" className="input-field mt-1.5 w-full" />
        </label>
        <p className="text-sm leading-6 text-dark-text3">Use your team's source workbook. The dashboard's Google connection must have access to it.</p>
        <div className="rounded-lg border border-dark-border p-3">
          <p className="mb-2 text-sm font-medium">Only these four tabs will be connected</p>
          <ul className="space-y-2 text-sm">{ORDER_QUEUES.map(name => {
            const queue = preview?.queues.find(item => item.name === name);
            return <li key={name} className="flex items-center gap-2"><Check size={14} className={queue ? "text-emerald-400" : "text-dark-text3"} /><span className="flex-1">{name}</span>{queue && <span className="text-dark-text3">{queue.count.toLocaleString()} item lines</span>}</li>;
          })}</ul>
        </div>
        <p className="text-sm leading-6 text-dark-text3">Source data refreshes about every 15 seconds while the page is open. Editable source cells save directly to Google Sheets; team assignments, work status and notes remain separate and shared.</p>
        {originalUrl && <p className="text-sm leading-6 text-amber-500">Changing workbooks keeps the previous workbook's saved work. Notes will not be copied to unrelated orders in the replacement workbook.</p>}
        {error && <p role="alert" className="rounded border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-400">{error}</p>}
        <footer className="flex flex-wrap justify-end gap-2 border-t border-dark-border pt-4">
          <button type="button" onClick={onClose} disabled={busy} className="btn-secondary">Cancel</button>
          {preview && <button type="button" onClick={() => void validate()} disabled={busy} className="btn-secondary">Check again</button>}
          <button type="submit" disabled={busy || !sheetUrl.trim()} className="btn-primary disabled:opacity-50">{busy && <Loader2 size={14} className="animate-spin" />}{busy ? "Checking workbook…" : preview ? originalUrl ? "Change connection" : "Connect workbook" : "Check workbook"}</button>
        </footer>
      </form>
    </div>
  </div>;
}
