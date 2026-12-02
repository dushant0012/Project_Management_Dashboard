import { PopupHeader } from "./PopupHeader";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, RotateCcw } from "lucide-react";

/* ── The dashboard's popup shell ───────────────────────────────
 * The large dialog this project already uses in the Designer details modal, the
 * Task Tracker and the permissions modal, pulled out so a new page gets the
 * same window rather than a fresh interpretation of one.
 *
 * What "the same window" means here, and why each part is not negotiable:
 *
 * * **The department rail folds, but never disappears.** Opening asks Layout to
 *   collapse the sidebar so the dialog gets the width, and closing puts it back
 *   the way the user had it. The backdrop still starts at `--tdo-sidebar-w`
 *   (published by Layout.tsx: 60px collapsed, 210px open) rather than at 0, so
 *   the rail stays reachable and somebody can leave for another page without
 *   closing the dialog first.
 * * **It resizes from any edge or corner.** Eight handles, and a Reset button in
 *   the header for when a drag goes wrong. The box is centred, so a west or
 *   north drag moves both sides at once — hence the doubled delta below.
 * * **Escape closes it, and a click on the backdrop closes it,** but a click
 *   inside never does.
 *
 * The drag writes straight to the node and commits to state only on release:
 * one paint per frame during a drag rather than a full React re-render per
 * mouse move, which is what keeps a big dialog smooth while it is resized.
 */

const MIN_W = 520;
const MIN_H = 380;

type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const HANDLES: { dir: Dir; className: string }[] = [
  { dir: "n",  className: "left-4 right-4 top-0 h-1.5 cursor-ns-resize" },
  { dir: "s",  className: "bottom-0 left-4 right-4 h-1.5 cursor-ns-resize" },
  { dir: "w",  className: "bottom-4 left-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "e",  className: "bottom-4 right-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "nw", className: "left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "sw", className: "bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "se", className: "bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize" },
];

function useResizablePopup(initialWidthRatio: number, initialHeightRatio: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const initial = () => ({
    w: Math.round(window.innerWidth * initialWidthRatio),
    h: Math.round(window.innerHeight * initialHeightRatio),
  });
  const [size, setSize] = useState(initial);

  const start = (event: React.PointerEvent, dir: Dir) => {
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current;
    if (!box) return;

    // Pointer events cover mouse, touch and pen from one path, and capture
    // keeps the drag alive when it leaves the 6px handle.
    const handle = event.currentTarget as Element;
    const pointerId = event.pointerId;
    try { (handle as any).setPointerCapture?.(pointerId); } catch { /* not fatal */ }

    const startX = event.clientX;
    const startY = event.clientY;
    const { w: startW, h: startH } = size;
    const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
    const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;

    let next = { w: startW, h: startH };
    let frame = 0;
    const paint = () => {
      frame = 0;
      box.style.width = `${next.w}px`;
      box.style.height = `${next.h}px`;
    };
    const onMove = (moveEvent: PointerEvent) => {
      next = {
        w: Math.max(MIN_W, Math.min(window.innerWidth - 24, startW + (moveEvent.clientX - startX) * dx)),
        h: Math.max(MIN_H, Math.min(window.innerHeight - 24, startH + (moveEvent.clientY - startY) * dy)),
      };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame);
      setSize(next);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      try { (handle as any).releasePointerCapture?.(pointerId); } catch { /* already gone */ }
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };

    document.body.style.userSelect = "none";
    document.body.style.cursor = getComputedStyle(handle).cursor;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return { ref, size, start, reset: () => setSize(initial()) };
}

export type ResizablePopupProps = {
  /** Icon tile at the top left — the page's own icon, so the dialog is
   *  recognisably part of the page that opened it. */
  icon: React.ElementType;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Sits between the title and the window buttons: status pills, links, the
   *  small controls that belong to this dialog rather than to a panel inside it. */
  headerExtra?: React.ReactNode;
  /** Optional left rail — the panel switcher. Hidden below `md`, where the
   *  caller shows the same switcher as a scrolling strip instead: a 180px rail
   *  on a phone leaves no room for the content it is meant to reveal. */
  rail?: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
  ariaLabel: string;
  widthRatio?: number;
  heightRatio?: number;
};

export default function ResizablePopup({
  icon: Icon, title, subtitle, headerExtra, rail, children,
  onClose, ariaLabel, widthRatio = 0.82, heightRatio = 0.88,
}: ResizablePopupProps) {
  const { ref, size, start, reset } = useResizablePopup(widthRatio, heightRatio);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Where focus came from, so it can be handed back to the row that opened
    // this rather than dumped at the top of the document on close.
    const opener = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab") return;

      // Keep Tab inside the dialog. Without this, tabbing walks out into the
      // page behind it, which for a screen-reader user means the dialog has
      // effectively vanished while still covering everything.
      const root = ref.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
        ),
      ).filter(el => el.offsetParent !== null || el === document.activeElement);
      if (!focusable.length) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    closeRef.current?.focus();

    // Lock the page behind the dialog, so a scroll gesture cannot move the list
    // underneath while somebody is reading the dialog on top of it. Counted, so
    // a dialog opened from inside a dialog does not unlock the page when only
    // the inner one closes.
    const body = document.body;
    const depth = Number(body.dataset.tdoDialogDepth || "0");
    if (depth === 0) {
      body.dataset.tdoPrevOverflow = body.style.overflow;
      body.style.overflow = "hidden";
    }
    body.dataset.tdoDialogDepth = String(depth + 1);

    // Ask Layout to fold the department rail away for as long as this is open,
    // and to put it back exactly as the user had it afterwards.
    window.dispatchEvent(new Event("tdo:dialog-open"));

    return () => {
      document.removeEventListener("keydown", onKey);
      const left = Number(body.dataset.tdoDialogDepth || "1") - 1;
      body.dataset.tdoDialogDepth = String(Math.max(0, left));
      if (left <= 0) {
        body.style.overflow = body.dataset.tdoPrevOverflow || "";
        delete body.dataset.tdoPrevOverflow;
        delete body.dataset.tdoDialogDepth;
      }
      window.dispatchEvent(new Event("tdo:dialog-close"));
      opener?.focus?.();
    };
  }, [onClose, ref]);

  return createPortal(
    <div
      style={{ left: "var(--tdo-sidebar-w, 60px)" }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="tdo-dialog-scrim fixed bottom-0 right-0 top-0 z-[90] flex items-center justify-center p-3 sm:p-6"
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onClick={(e) => e.stopPropagation()}
        style={{ width: size.w, height: size.h, maxWidth: "100%", maxHeight: "100%" }}
        className="animate-expand-down relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-dark-bg2 shadow-[0_32px_80px_-24px_rgba(15,23,42,0.45)] dark:border-dark-border2 dark:shadow-[0_32px_80px_-20px_rgba(0,0,0,0.75)]"
      >
        {HANDLES.map(({ dir, className }) => (
          <div
            key={dir}
            onPointerDown={(e) => start(e, dir)}
            style={{ touchAction: "none" }}
            className={`absolute z-30 ${className}`}
          />
        ))}

        <PopupHeader review={{ kind: "resizable_details", label: "Details" }} crumbs={ariaLabel} kind={<span className="tm-pillbtn"><Icon size={14} /></span>}
          title={<h2 className="tm-ttl">{title}</h2>} subtitle={subtitle}
          actions={<>
            {headerExtra}
            <button
              type="button" onClick={reset} title="Reset window size"
              aria-label="Reset window size"
              className="hidden cursor-pointer rounded-lg p-2.5 text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text sm:block focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <RotateCcw className="h-[18px] w-[18px]" />
            </button>
            <button
              ref={closeRef}
              type="button" onClick={onClose} title="Close (Esc)" aria-label="Close"
              className="cursor-pointer rounded-lg p-2.5 text-dark-text3 transition-colors hover:bg-rose-500/10 hover:text-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <X className="h-[18px] w-[18px]" />
            </button>
          </>} />

        <div className="flex min-h-0 flex-1">
          {rail && (
            <nav className="hidden w-[188px] shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50 p-2.5 dark:border-dark-border dark:bg-dark-bg md:block">
              {rail}
            </nav>
          )}
          <div className="min-w-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
