import { PopupHeader } from "../../ui/PopupHeader";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

type Props = { title: string; description?: string; onClose: () => void; children: ReactNode; wide?: boolean };

export function OrderDialog({ title, description, onClose, children, wide = false }: Props) {
  const titleId = useId();
  const descriptionId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeRef.current(); }
      if (event.key !== "Tab" || !panel.current) return;
      const elements = Array.from(panel.current.querySelectorAll<HTMLElement>("button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex='0']"))
        .filter(element => element.getClientRects().length > 0);
      if (!elements.length) { event.preventDefault(); panel.current.focus(); return; }
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", handleKey);
    return () => { document.body.style.overflow = oldOverflow; document.removeEventListener("keydown", handleKey); priorFocus?.focus(); };
  }, []);

  return <div className="tdo-dialog-scrim fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-2 sm:p-6" onMouseDown={event => { if (event.target === event.currentTarget) closeRef.current(); }}>
    <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}
      className={`flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-xl border border-dark-border2 bg-dark-bg2 text-dark-text shadow-2xl outline-none ${wide ? "max-w-5xl" : "max-w-xl"}`}>
      <PopupHeader review={{ kind: "order_dialog", label: "Order dialog" }} crumbs={title} title={<h2 id={titleId} className="tm-ttl">{title}</h2>}
        subtitle={description ? <p id={descriptionId}>{description}</p> : undefined}
        actions={<button type="button" onClick={() => closeRef.current()} aria-label="Close dialog" className="tm-ibtn"><X size={18} /></button>} />
      <div className="overflow-y-auto p-5">{children}</div>
    </div>
  </div>;
}
