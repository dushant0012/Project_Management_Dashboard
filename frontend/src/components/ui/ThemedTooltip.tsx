import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type TooltipPosition = { left: number; top: number };

export function ThemedTooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  const id = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TooltipPosition>({ left: 0, top: 0 });

  const hide = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    window.addEventListener("keydown", dismiss);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !tooltipRef.current) return;
    const anchor = anchorRef.current.getBoundingClientRect();
    const tooltip = tooltipRef.current.getBoundingClientRect();
    const gutter = 8;
    const left = Math.min(window.innerWidth - tooltip.width / 2 - gutter, Math.max(tooltip.width / 2 + gutter, anchor.left + anchor.width / 2));
    const above = anchor.top - tooltip.height - gutter;
    setPosition({ left, top: above >= gutter ? above : anchor.bottom + gutter });
  }, [content, open]);

  return (
    <span ref={anchorRef} className="inline-flex min-w-0 max-w-full" aria-describedby={open ? id : undefined} onMouseEnter={() => setOpen(true)} onMouseLeave={hide} onFocus={() => setOpen(true)} onBlur={hide}>
      {children}
      {open && typeof document !== "undefined" && createPortal(
        <div ref={tooltipRef} id={id} role="tooltip" className="pointer-events-none fixed z-[12000] max-w-xs -translate-x-1/2 rounded-lg border border-dark-border bg-dark-bg2 px-2.5 py-1.5 text-[10px] font-medium leading-relaxed text-dark-text shadow-xl" style={{ left: position.left, top: position.top }}>
          {content}
        </div>,
        document.body,
      )}
    </span>
  );
}
