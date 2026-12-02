import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** A toolbar button that opens a panel below it; fixed so the toolbar's overflow can't clip it. */
export function DropPanel({ label, icon, badge, onOpenChange, children }: {
  label: ReactNode; icon?: ReactNode; badge?: ReactNode;
  onOpenChange?: (open: boolean) => void; children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const wrap = useRef<HTMLDivElement>(null);
  const changeRef = useRef(onOpenChange);
  changeRef.current = onOpenChange;
  const set = useCallback((next: boolean) => {
    if (next && wrap.current) {
      const r = wrap.current.getBoundingClientRect();
      setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 348)) });
    }
    setIsOpen(next); changeRef.current?.(next);
  }, []);
  useEffect(() => {
    if (!isOpen) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) set(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") set(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("mousedown", away); document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", away, true); window.removeEventListener("resize", away);
    };
  }, [isOpen, set]);
  const on = badge !== undefined && badge !== null && badge !== false && badge !== 0;
  return (
    <div className="au-qfwrap" ref={wrap}>
      <button type="button" className={`tm-btn ghost sm au-qfbtn ${on ? "on" : ""}`} aria-expanded={isOpen} aria-haspopup="dialog" onClick={() => set(!isOpen)}>
        {icon}{label}{on && <em>{badge}</em>}<ChevronDown size={14} aria-hidden />
      </button>
      {isOpen && <div className="au-qfpop" style={{ top: pos.top, left: pos.left }}>{children(() => set(false))}</div>}
    </div>
  );
}
