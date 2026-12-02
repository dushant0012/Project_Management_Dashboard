import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

export function InventoryToolbarActions({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); root.current?.querySelector<HTMLButtonElement>(".inventory-more-trigger")?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return <div ref={root} className={`inventory-toolbar-actions ${open ? "is-open" : ""}`}>
    <button type="button" className="btn-secondary inventory-more-trigger" aria-expanded={open} aria-controls={id}
      aria-label="More inventory actions" onClick={() => setOpen(value => !value)}><MoreHorizontal size={16} />More</button>
    <div id={id} className="inventory-toolbar-actions-content">{children}</div>
  </div>;
}
