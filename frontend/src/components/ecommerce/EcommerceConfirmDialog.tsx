import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Trash2 } from "lucide-react";
import { errorMessage, sidebarInset } from "../../lib/ecommerce";

/** "Do you really want to delete…?" — same look as the PDP Process delete dialog.
    The scrim starts at the sidebar's edge, so the sidebar stays fully visible. */
export default function EcommerceConfirmDialog({ title, detail, items, confirmLabel = "Delete", onConfirm, onClose }: {
  title: ReactNode;
  detail: string;
  items?: string[];
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [inset] = useState(sidebarInset);
  const close = useCallback(() => { if (!busyRef.current) onClose(); }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== "Tab") return;
      const nodes = panel.current?.querySelectorAll<HTMLElement>("button:not([disabled]), [tabindex='0']");
      if (!nodes?.length) { event.preventDefault(); return; }
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("keydown", onKey, true); if (opener?.isConnected) opener.focus(); };
  }, [close]);

  return createPortal(<div className="fixed inset-y-0 right-0 z-[10001] flex items-center justify-center p-4" style={{ left: inset }}>
    <div className="tdo-dialog-scrim absolute inset-0" onClick={close} aria-hidden />
    <div ref={panel} role="alertdialog" aria-modal="true" aria-labelledby={titleId} className="tdo-dialog-panel relative w-full max-w-[440px] overflow-hidden rounded-md border border-dark-border2/70 bg-dark-bg2 shadow-[0_24px_60px_-16px_rgba(15,23,42,0.45)] dark:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.75)]">
      <div className="flex max-h-[85vh] flex-col items-center overflow-auto px-6 pb-5 pt-6 text-center">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"><AlertTriangle size={18} /></span>
        <h2 id={titleId} className="mt-3 text-[15px] font-medium leading-snug text-dark-text">{title}</h2>
        <p className="mt-2 text-xs leading-relaxed text-dark-text2">{detail}</p>
        {items && items.length > 0 && <ul tabIndex={0} aria-label="Selected items" className="custom-scrollbar mt-4 max-h-48 w-full shrink-0 overflow-y-auto rounded-md border border-dark-border bg-dark-bg p-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          {items.map((item, index) => <li key={index} className="truncate rounded-md px-2 py-1.5 font-mono text-xs text-dark-text2" title={item}>{item}</li>)}
        </ul>}
        {error && <p role="alert" className="mt-3 w-full rounded-md border border-rose-500/25 bg-rose-500/10 p-2 text-xs text-rose-700 dark:text-rose-300">{error}</p>}
        <div className="mt-5 grid w-full shrink-0 grid-cols-2 gap-2">
          <button ref={cancel} type="button" disabled={busy} onClick={close} className="inline-flex h-9 cursor-pointer items-center justify-center rounded-md border border-dark-border bg-dark-bg2 text-xs font-bold text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-60">Cancel</button>
          <button type="button" disabled={busy} onClick={async () => {
            if (busyRef.current) return;
            busyRef.current = true; setBusy(true); setError("");
            try { await onConfirm(); busyRef.current = false; onClose(); }
            catch (reason) { setError(errorMessage(reason)); }
            finally { busyRef.current = false; setBusy(false); }
          }} className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 text-xs font-bold text-rose-700 transition-colors duration-150 hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:cursor-not-allowed disabled:opacity-60 dark:text-rose-300"><Trash2 size={13} />{busy ? "Deleting…" : confirmLabel}</button>
        </div>
      </div>
    </div>
  </div>, document.body);
}
