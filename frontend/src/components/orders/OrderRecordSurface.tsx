import { PopupHeader } from "../ui/PopupHeader";
import RecordTools from "../record-tools/RecordTools";
import type { RecordToolContext } from "../record-tools/model";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Package, RotateCcw, X } from "lucide-react";
import { RESIZE_HANDLES, useResizableDialog } from "../customer-master/useResizableDialog";
import { useEscapeLayer } from "../task_management/escape";

/** The same record presentation in Orders and inside a master-template tab. */
export function OrderRecordSurface({ title, subtitle, label, headerExtra, children, onClose, embedded = false, tools }: {
  title: string; subtitle?: string; label: string; headerExtra?: ReactNode; children: ReactNode; onClose: () => void; embedded?: boolean; tools?: RecordToolContext;
}) {
  const close = useRef(onClose); close.current = onClose;
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useResizableDialog(!embedded, `tdo.orders.${label}.record-size`);
  useEscapeLayer(() => close.current(), !embedded);
  useEffect(() => {
    if (embedded) return;
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.dispatchEvent(new Event("tdo:dialog-open"));
    closeButton.current?.focus();
    return () => { document.body.style.overflow = overflow; window.dispatchEvent(new Event("tdo:dialog-close")); opener?.focus(); };
  }, [embedded]);
  if (embedded) return <section aria-label={`${label} order details`} className="min-w-0 space-y-4 text-dark-text">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dark-border bg-dark-bg2 p-4"><div><h3 className="text-sm font-bold">{title}</h3>{subtitle && <p className="mt-1 text-xs text-dark-text3">{subtitle}</p>}</div>{headerExtra}</div>
    {tools ? <RecordTools context={tools} label={label}>{children}</RecordTools> : children}
  </section>;
  return createPortal(<div className="theme-overlay fixed inset-y-0 z-[10040] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-lg sm:p-6" style={{ left: "var(--tdo-sidebar-w,60px)", right: "var(--tdo-right-panel-w,0px)" }} onMouseDown={event => { if (event.target === event.currentTarget) close.current(); }}>
    <div ref={dialog.ref} role="dialog" aria-modal="true" aria-label={`${label}: ${title}`} className="relative flex max-h-full max-w-full flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 text-dark-text shadow-2xl" style={{ width: dialog.size.w, height: dialog.size.h }}
      onKeyDown={event => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]'));
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      {RESIZE_HANDLES.map(handle => <div key={handle.dir} onPointerDown={event => dialog.start(event, handle.dir)} className={`absolute z-30 ${handle.className}`} aria-hidden />)}
      <PopupHeader review={{ kind: "order_record", label: "Order details" }} crumbs={label} kind={<span className="tm-pillbtn"><Package size={13} />{label}</span>}
        title={<h2 className="tm-ttl" title={title}>{title}</h2>} subtitle={subtitle}
        actions={<>{headerExtra}<button type="button" onClick={dialog.reset} aria-label="Reset modal size" className="tm-ibtn"><RotateCcw size={16} /></button><button ref={closeButton} type="button" onClick={() => close.current()} aria-label="Close modal" className="tm-ibtn"><X size={18} /></button></>} />
      {!tools && <div className="shrink-0 border-b border-dark-border px-6 py-3"><span className="inline-flex rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white">{label}</span></div>}
      <div className="min-h-0 flex-1 overflow-auto p-5 custom-scrollbar">{tools ? <RecordTools context={tools} label={label}>{children}</RecordTools> : children}</div>
      <footer className="flex shrink-0 justify-end border-t border-dark-border px-5 py-3"><button type="button" className="btn-secondary" onClick={() => close.current()}>Close</button></footer>
    </div>
  </div>, document.body);
}
