import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

export default function ReturnInfo({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 8, top: 8, width: 288, maxHeight: 320 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<number | null>(null);
  const keepOpen = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    setOpen(true);
  };
  const closeSoon = () => {
    if (document.activeElement === buttonRef.current) return;
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 150);
  };
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = buttonRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(288, Math.max(0, window.innerWidth - 16));
      const height = tooltipRef.current?.getBoundingClientRect().height || 0;
      const below = anchor.bottom + 8;
      const preferredTop = below + height > window.innerHeight - 8 ? anchor.top - height - 8 : below;
      setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), top: Math.max(8, Math.min(preferredTop, window.innerHeight - height - 8)), width, maxHeight: Math.max(0, window.innerHeight - 16) });
    };
    place();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    };
  }, [open]);
  return (
    <span className="inline-flex shrink-0 align-middle" onMouseEnter={keepOpen} onMouseLeave={closeSoon}>
      <button ref={buttonRef} type="button" aria-label={label} aria-describedby={open ? id : undefined}
        onFocus={keepOpen} onBlur={() => setOpen(false)} onClick={keepOpen}
        onKeyDown={event => { if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}
        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent">
        <Info size={14} aria-hidden="true" />
      </button>
      {open && createPortal(<span ref={tooltipRef} id={id} role="tooltip" style={position} onMouseEnter={keepOpen} onMouseLeave={closeSoon} className="fixed z-[10020] overflow-y-auto whitespace-normal rounded-md border border-dark-border2 bg-dark-bg2 p-3 text-left text-xs font-normal normal-case leading-relaxed text-dark-text2 shadow-lg">{children}</span>, document.body)}
    </span>
  );
}
