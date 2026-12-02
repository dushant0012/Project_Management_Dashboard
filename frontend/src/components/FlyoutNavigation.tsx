import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronsLeft, ChevronsRight } from "lucide-react";

/* Each person can drag a kept-open panel wider to read long names; one width per panel, kept in this browser. */
const WIDTH_DEFAULT = 248, WIDTH_MIN = 200, WIDTH_MAX = 440;
const fitWidth = (value: number) => Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, value)));
const widthKey = (label: string) => `tdo.flyout_panel.width.${label.toLowerCase().replace(/\s+/g, "_")}.v1`;
const readWidth = (label: string) => { try { const v = Number(localStorage.getItem(widthKey(label))); return v ? fitWidth(v) : WIDTH_DEFAULT; } catch { return WIDTH_DEFAULT; } };
const saveWidth = (label: string, value: number) => { try { localStorage.setItem(widthKey(label), String(value)); } catch { /* not remembered */ } };

/** Keep the icon rail visible while its navigation panel opens beside it.
 *  With hideRailWhenPinned, a kept-open panel stands alone (the rail would only repeat it). */
export default function FlyoutNavigation({ label, rail, children, hideRailWhenPinned = true, defaultPinned = false }: {
  label: string;
  rail: (open: () => void) => ReactNode;
  children: ReactNode;
  hideRailWhenPinned?: boolean;
  /** Start with the panel kept open. */
  defaultPinned?: boolean;
}) {
  const [pinned, setPinned] = useState(defaultPinned);
  // Keep an explicitly opened panel open while the user works in the page.
  const [peek, setPeek] = useState(false);
  const [width, setWidth] = useState(() => readWidth(label));
  const timer = useRef<number | undefined>(undefined);
  const railRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const clear = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // A click always keeps the panel open, including on narrow screens.
  const open = () => { clear(); setPinned(true); setPeek(false); };
  const close = () => { clear(); setPinned(false); setPeek(false); };
  const expanded = pinned || peek;
  const railHidden = hideRailWhenPinned && pinned;

  const changeWidth = (value: number) => { const next = fitWidth(value); setWidth(next); saveWidth(label, next); };
  // Drag the panel's right edge. The page may be CSS-zoomed, so pointer px are scaled back to CSS px.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const el = panelRef.current;
    const zoom = el ? el.getBoundingClientRect().width / (el.offsetWidth || 1) || 1 : 1;
    const startX = event.clientX, startWidth = width;
    let latest = startWidth;
    const move = (e: PointerEvent) => { latest = fitWidth(startWidth + (e.clientX - startX) / zoom); setWidth(latest); };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      saveWidth(label, latest);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return <div className="sticky top-0 flex h-screen shrink-0 self-start" style={{ zIndex: 40 }}
    onMouseEnter={() => { clear(); if (window.matchMedia("(hover: hover)").matches) setPeek(true); }}
    onMouseLeave={() => { clear(); timer.current = window.setTimeout(() => setPeek(false), 220); }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPeek(false); }}
    onKeyDown={event => { if (event.key === "Escape") { close(); railRef.current?.querySelector<HTMLButtonElement>("button")?.focus(); } }}>
    {!railHidden && <nav ref={railRef} aria-label={`${label} shortcuts`} className="w-[60px] shrink-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-r border-dark-border bg-dark-bg2 p-2">
      <button type="button" aria-label={pinned ? `Collapse ${label} panel` : `Expand ${label} panel`}
        aria-expanded={expanded} onClick={pinned ? close : open}
        className="mb-2 flex h-9 w-full items-center justify-center rounded-md text-dark-text3 hover:bg-dark-bg3">
        {pinned ? <ChevronsLeft size={16} /> : <ChevronsRight size={16} />}
      </button>
      {rail(open)}
    </nav>}
    {expanded && <aside ref={panelRef} aria-label={`${label} navigation`}
      onClickCapture={event => {
        // Selecting a bot, skill, worksheet or product view in the hover panel
        // must pin it just like clicking its shortcut in the icon rail.
        if (!(event.target as HTMLElement).closest("[data-flyout-close]")) open();
      }}
      style={{ width }}
      className={`${railHidden ? "relative" : pinned ? "absolute left-[60px] top-0 shadow-xl md:relative md:left-auto md:top-auto md:shadow-none" : "absolute left-[60px] top-0 shadow-xl"} flex h-full max-w-[calc(100vw-120px)] shrink-0 flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-r border-dark-border bg-dark-bg2 p-2 text-dark-text`}>
      <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 px-2">
        <h2 className="text-[13px] font-semibold">{label}</h2>
        <button type="button" data-flyout-close aria-label={`Close ${label} panel`} onClick={close} className="rounded-md p-1.5 text-dark-text3 hover:bg-dark-bg3"><ChevronsLeft size={15} /></button>
      </div>
      {children}
    </aside>}
    {pinned && <div role="separator" aria-orientation="vertical" aria-label={`Resize ${label} panel`} tabIndex={0}
      aria-valuemin={WIDTH_MIN} aria-valuemax={WIDTH_MAX} aria-valuenow={width} title="Drag to resize, double-click to reset"
      onPointerDown={startResize} onDoubleClick={() => changeWidth(WIDTH_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") { e.preventDefault(); changeWidth(width - 16); }
        if (e.key === "ArrowRight") { e.preventDefault(); changeWidth(width + 16); }
      }}
      className="group relative -ml-1 hidden w-2 shrink-0 cursor-col-resize touch-none focus-visible:outline-none md:block">
      <span className="absolute inset-y-0 left-[3px] w-[2px] rounded-full bg-transparent transition-colors duration-150 group-hover:bg-dark-accent group-focus-visible:bg-dark-accent" aria-hidden />
    </div>}
  </div>;
}
