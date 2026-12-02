import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Loader2, Minimize2, X, ZoomIn } from "lucide-react";
import type { WorkfolioScreenshot } from "../../lib/workfolioCustomTemplate";

type Props = {
  shot: WorkfolioScreenshot;
  employeeName: string;
  capturedAt: string;
  index: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
};

export function WorkfolioScreenshotViewer(props: Props) {
  const { shot, employeeName, capturedAt, index, count, onPrevious, onNext, onClose } = props;
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const current = useRef(props);
  current.current = props;
  const [zoomedUrl, setZoomedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const zoomed = zoomedUrl === shot.image_url;
  const failed = failedUrl === shot.image_url;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    // Keep the daily-detail modal mounted, but inaccessible behind this viewer.
    const underlying = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
      .filter(element => element !== panelRef.current && !element.contains(panelRef.current))
      .map(element => ({ element, inert: element.inert, hidden: element.getAttribute("aria-hidden") }));
    for (const { element } of underlying) { element.inert = true; element.setAttribute("aria-hidden", "true"); }
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!["Escape", "ArrowLeft", "ArrowRight", "Tab"].includes(event.key)) return;
      // Capture before the record modal's Escape and focus-trap handlers.
      event.stopImmediatePropagation();
      const active = current.current;
      if (event.key === "Escape") { event.preventDefault(); active.onClose(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); if (active.index > 0) active.onPrevious(); }
      else if (event.key === "ArrowRight") { event.preventDefault(); if (active.index >= 0 && active.index < active.count - 1) active.onNext(); }
      else {
        const controls = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') || []);
        const first = controls[0], last = controls.at(-1);
        const outside = !controls.includes(document.activeElement as HTMLButtonElement);
        if (event.shiftKey && (document.activeElement === first || outside)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || outside)) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      for (const { element, inert, hidden } of underlying) {
        element.inert = inert;
        if (hidden === null) element.removeAttribute("aria-hidden"); else element.setAttribute("aria-hidden", hidden);
      }
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  return createPortal(<div className="fixed inset-0 z-[11000] flex items-center justify-center bg-slate-950/85 p-2 backdrop-blur-sm sm:p-5" onMouseDown={event => {
    event.stopPropagation();
    if (event.target === event.currentTarget) onClose();
  }}>
    <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="flex h-[94dvh] w-full max-w-[1800px] min-w-0 flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950 text-white shadow-2xl">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="truncate text-xs font-semibold">{shot.app_title || "Activity screenshot"}</h2>
          <p className="mt-1 truncate text-xs text-slate-300">{employeeName} · {capturedAt}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" aria-label={zoomed ? "Fit screenshot to screen" : "View screenshot at actual size"} aria-pressed={zoomed} onClick={() => setZoomedUrl(zoomed ? null : shot.image_url)} className="flex h-10 items-center gap-2 rounded-lg border border-white/20 px-3 text-xs hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">
            {zoomed ? <Minimize2 size={16} /> : <ZoomIn size={16} />}<span className="hidden sm:inline">{zoomed ? "Fit to screen" : "Actual size"}</span>
          </button>
          <button ref={closeRef} type="button" aria-label="Close screenshot preview" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-lg hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"><X size={21} /></button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        {!failed && loadedUrl !== shot.image_url && <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-xs text-slate-300"><Loader2 size={20} className="animate-spin" />Loading screenshot…</div>}
        <div className={`h-full w-full overscroll-contain ${zoomed ? "overflow-auto" : "flex items-center justify-center overflow-hidden p-2 sm:px-16 sm:py-4"}`}>
          {failed ? <p role="alert" className="m-auto max-w-md p-6 text-center text-xs text-slate-300">This screenshot could not be loaded. Close the preview and refresh the screenshot links, or try another capture.</p> : <img key={shot.image_url} src={shot.image_url} alt={shot.app_title || "Employee activity screenshot"} referrerPolicy="no-referrer" decoding="async" onLoad={() => setLoadedUrl(shot.image_url)} onError={() => setFailedUrl(shot.image_url)} className={zoomed ? "block max-h-none max-w-none" : "block h-full w-full object-contain"} />}
        </div>
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 px-4 py-3">
        <button type="button" aria-label="Previous screenshot" disabled={index <= 0} onClick={onPrevious} className="flex h-10 items-center gap-2 rounded-lg border border-white/20 px-3 text-xs font-medium hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:opacity-30"><ChevronLeft size={18} /><span>Previous</span></button>
        <div className="text-center"><p aria-live="polite" className="text-xs tabular-nums">Screenshot {index >= 0 ? index + 1 : 1} of {Math.max(count, 1)} loaded</p><p className="mt-1 hidden text-[10px] text-slate-400 sm:block">← → to navigate · Esc to close{zoomed ? " · Scroll to inspect" : ""}</p></div>
        <button type="button" aria-label="Next screenshot" disabled={index < 0 || index >= count - 1} onClick={onNext} className="flex h-10 items-center gap-2 rounded-lg border border-white/20 px-3 text-xs font-medium hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:opacity-30"><span>Next</span><ChevronRight size={18} /></button>
      </footer>
    </div>
  </div>, document.body);
}
