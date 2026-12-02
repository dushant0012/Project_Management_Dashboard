import { useRef, useState, type ReactNode } from "react";
import { AnchoredPopover } from "./AnchoredPopover";

export function OverflowPills({ items, label, className }: { items: ReactNode[]; label: string; className: string }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);

  return <>
    <button ref={anchorRef} type="button" title={`Show ${items.length} more`} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} className={className}
      onClick={event => { event.stopPropagation(); setOpen(value => !value); }}>
      +{items.length}
    </button>
    {open && <AnchoredPopover anchorRef={anchorRef} width={240} onClose={() => setOpen(false)}
      className="rounded-lg border border-dark-border bg-dark-bg2 p-3 text-dark-text shadow-xl">
      <div role="dialog" aria-label={label}>
        <div className="mb-2 text-xs font-semibold">{label}</div>
        <div className="flex flex-wrap gap-1.5">{items}</div>
      </div>
    </AnchoredPopover>}
  </>;
}
