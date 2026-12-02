import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useEscapeLayer } from "./escape";

export function TaskFormDialog({ title, children, actions, onClose, onSubmit, closeLabel = "Close", closeDisabled = false }: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  onSubmit: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
}) {
  const dialog = useRef<HTMLFormElement>(null);
  const close = () => { if (!closeDisabled) onClose(); };
  useEscapeLayer(close);

  useEffect(() => {
    const opener = document.activeElement;
    (dialog.current?.querySelector<HTMLElement>("[data-dialog-focus]") ?? dialog.current)?.focus({ preventScroll: true });
    return () => { if (opener instanceof HTMLElement) opener.focus({ preventScroll: true }); };
  }, []);

  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 130 }}>
      <div className="tm-mback" onClick={close} aria-hidden />
      <form ref={dialog} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="tm-mpanel tm-nt outline-none"
        onSubmit={event => { event.preventDefault(); onSubmit(); }}>
        <header className="tm-nt-head">
          <h2>{title}</h2>
          <button type="button" className="tm-ibtn" aria-label={closeLabel} disabled={closeDisabled} onClick={close}><X size={16} /></button>
        </header>
        <div className="tm-nt-body">{children}</div>
        <footer className="tm-nt-foot">{actions}</footer>
      </form>
    </div>, document.body,
  );
}
