import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Image as ImageIcon, Minus, Plus, X } from "lucide-react";
import { useEscapeLayer } from "../task_management/escape";

export function RecordHeaderImage({ src, title }: { src: string; title: string }) {
  const [hover, setHover] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEscapeLayer(() => setOpen(false), open);
  useEffect(() => { setOpen(false); setHover(null); setZoom(1); setFailed(false); }, [src]);
  useEffect(() => {
    const hide = () => setHover(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => { window.removeEventListener("scroll", hide, true); window.removeEventListener("resize", hide); };
  }, []);
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    return () => { trigger.current?.focus(); };
  }, [open]);
  const showHover = () => {
    if (open || failed || !trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const width = Math.min(280, window.innerWidth - 24), height = Math.min(340, window.innerHeight - 24);
    setHover({ width, height, left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)), top: Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - height - 12)) });
  };
  return <>
    <button ref={trigger} type="button" aria-label={`Enlarge image for ${title}`} disabled={failed}
      className="grid h-12 w-12 shrink-0 cursor-zoom-in place-items-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border dark:bg-dark-bg3"
      onMouseEnter={showHover} onMouseLeave={() => setHover(null)} onFocus={showHover} onBlur={() => setHover(null)}
      onClick={() => { setHover(null); setZoom(1); setOpen(true); }}>
      {failed ? <ImageIcon size={20} className="text-slate-400" /> : <img src={src} alt={title} className="h-full w-full object-cover" onError={() => { setFailed(true); setHover(null); }} />}
    </button>
    {hover && !open && createPortal(<div role="tooltip" aria-label={`${title} image preview`} className="pointer-events-none fixed z-[11010] rounded-xl border border-slate-200 bg-white p-2 shadow-2xl dark:border-dark-border dark:bg-dark-bg2" style={hover}>
      <img src={src} alt={title} className="h-full w-full rounded-lg object-contain" />
    </div>, document.body)}
    {open && createPortal(<div className="theme-overlay fixed inset-0 z-[11020] grid place-items-center bg-slate-950/75 p-4 backdrop-blur-sm" onMouseDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) setOpen(false); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={`${title} enlarged image`} className="flex max-h-[92vh] w-fit max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950 shadow-2xl"
        onKeyDown={event => {
          if (event.key !== "Tab") return;
          const controls = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
          const first = controls[0], last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}>
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3 text-white"><b className="min-w-0 flex-1 truncate text-sm" title={title}>{title}</b>
          <button type="button" aria-label="Zoom out" disabled={zoom <= 1} className="rounded-md p-2 hover:bg-white/10 disabled:opacity-30" onClick={() => setZoom(value => Math.max(1, value - 0.5))}><Minus size={16} /></button>
          <span className="w-10 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in" disabled={zoom >= 3} className="rounded-md p-2 hover:bg-white/10 disabled:opacity-30" onClick={() => setZoom(value => Math.min(3, value + 0.5))}><Plus size={16} /></button>
          <button ref={closeButton} type="button" aria-label="Close enlarged image" className="rounded-md p-2 hover:bg-white/10" onClick={() => setOpen(false)}><X size={18} /></button>
        </div>
        <div className="max-h-[80vh] max-w-[92vw] overflow-auto p-3"><img src={src} alt={title} draggable={false} className="block object-contain" style={{ height: `${Math.min(window.innerHeight * 0.74, 900) * zoom}px`, maxWidth: zoom === 1 ? "88vw" : "none" }} /></div>
      </div>
    </div>, document.body)}
  </>;
}
