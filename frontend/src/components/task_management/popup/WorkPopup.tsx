import { PopupHeader } from "../../ui/PopupHeader";
/*
 * The big pop-up from the Option E template (Loom 2: "always a big pop-up,
 * Overview is one of the tabs, the open tab fills the window"), used by tasks,
 * steps at any depth and audit checks.
 *
 * It keeps the dashboard's dialog contract that ResizablePopup follows: it
 * starts right of the sidebar, asks Layout to fold the rail
 * (tdo:dialog-open/close, depth-counted there), locks the page scroll with the
 * same shared depth counter, keeps Tab inside, and hands focus back to the
 * row that opened it. A pop-up opened from another sits slightly smaller, so
 * the one behind stays visible; Escape closes only the top one.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, X } from "lucide-react";
import { ProductPopupTabs, ProductTabIcon } from "../../products/ProductPopupHeader";
import { RESIZE_HANDLES, useResizableDialog, type Dir } from "../../customer-master/useResizableDialog";
import { useEscapeLayer } from "../escape";
import { applyMasterPopupTabs, useLinkedMasterLook } from "../../../lib/masterShared";
import "../template.css";

export type PopupTab = { key: string; label: string; icon: ReactNode; count?: number | string };

export function WorkPopup({ depth = 0, crumbs, actions, title, kind, tabs: ownTabs, activeTab, onTab, tabsEnd, footer, children, onClose, ariaLabel, embedded = false, hideChrome = false, leading, review, variant = "task", sizeStorageKey, tabsHidden = false }: {
  depth?: number; crumbs: ReactNode; actions?: ReactNode; title: ReactNode; kind: ReactNode;
  tabs: PopupTab[]; activeTab: string; onTab: (key: string) => void; tabsEnd?: ReactNode; footer?: ReactNode;
  children: ReactNode; onClose: () => void; ariaLabel: string;
  embedded?: boolean; hideChrome?: boolean; leading?: ReactNode; variant?: "task" | "products"; sizeStorageKey?: string;
  /** Manager review pill beside the title (Status / Not approved / Working on it / Approved), one per kind of pop-up. */
  review?: { kind: string; label: string };
  /** No tab row: the pop-up shows its sections itself (Task Template › Customize has a side panel). */
  tabsHidden?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // On a Master-linked page the tabs follow Master Template > Customize > Pop-up tabs (order and hidden), for the tabs this pop-up has.
  const tabs = applyMasterPopupTabs(ownTabs, useLinkedMasterLook()?.popupTabs, tab => tab.key, tab => tab.label);
  const productDialog = useResizableDialog(variant === "products" && !embedded, sizeStorageKey ?? "tdo.productErrors.vendorDialogSize.v1");
  useEscapeLayer(onClose, !embedded);
  // A task-style pop-up may remember its size under its own key (Task Template › Customize); the rest share one.
  const { chosen, start, reset } = usePopupSize(panel, (variant === "task" && sizeStorageKey) || SIZE_KEY);

  useEffect(() => {
    if (embedded) return;
    const opener = document.activeElement as HTMLElement | null;
    const body = document.body;
    const level = Number(body.dataset.tdoDialogDepth || "0");
    if (level === 0) {
      body.dataset.tdoPrevOverflow = body.style.overflow;
      body.style.overflow = "hidden";
    }
    body.dataset.tdoDialogDepth = String(level + 1);
    window.dispatchEvent(new Event("tdo:dialog-open"));
    (panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current)?.focus();

    const trapTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !panel.current) return;
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )).filter((el) => el.offsetParent !== null);
      if (!focusable.length || !panel.current.contains(document.activeElement)) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", trapTab);
    return () => {
      document.removeEventListener("keydown", trapTab);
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
  }, [embedded]);

  if (embedded) return (
    <section className="tm-e flex min-h-[360px] flex-col" aria-label={ariaLabel}>
      {!hideChrome && <>
        <div className="tm-crumbs mb-3">{crumbs}</div>
        <div className="tm-ttop">{kind}{title}</div>
        <nav className="tm-ptabs" role="tablist" aria-label="Subtask sections">
          {tabs.map(tab => <button key={tab.key} type="button" role="tab" aria-selected={activeTab === tab.key} className={activeTab === tab.key ? "on" : ""} onClick={() => onTab(tab.key)}>
            <ProductTabIcon label={tab.label} icon={tab.icon} />{tab.label}{tab.count !== undefined && <span className="tm-n">{tab.count}</span>}
          </button>)}
        </nav>
      </>}
      <div className="min-h-0 flex-1 py-4">{children}</div>
      {footer}
    </section>
  );

  // Each pop-up opened from another (a subtask, its subtask…) sits visibly smaller.
  const inset = Math.min(depth, 3) * 44;
  // Default box unchanged; a size the user dragged to is used while it fits the screen.
  const width = `min(${chosen ? chosen.w : 1480 - inset * 2}px, calc(100% - ${inset * 2}px))`;
  const height = chosen ? `min(${chosen.h}px, calc(100% - ${inset * 2}px))` : `calc(100% - ${inset * 2}px)`;
  if (variant === "products") return createPortal(
    <div className="oh-dm-overlay tm-e fixed inset-y-0 flex items-center justify-center p-3 sm:p-4" style={{ left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)", zIndex: 10000 + depth }}>
      <div className="absolute inset-0 bg-black/45 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div ref={node => { panel.current = node; productDialog.ref.current = node; }} role="dialog" aria-modal="true" aria-label={ariaLabel} tabIndex={-1} className="oh-dm-panel relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-dark-border bg-dark-bg2 shadow-2xl outline-none" style={{ width: productDialog.size.w, height: productDialog.size.h, maxWidth: "100%", maxHeight: "100%" }}>
        {RESIZE_HANDLES.map(({ dir, className }) => <span key={dir} aria-hidden onPointerDown={event => productDialog.start(event, dir)} className={`absolute z-30 hidden touch-none sm:block ${className}`} />)}
        <PopupHeader navigation={leading} crumbs={crumbs} kind={kind} title={title} review={review}
          actions={<>{actions}{productDialog.customized && <button type="button" className="tm-ibtn" onClick={productDialog.reset} aria-label="Reset size" title="Reset size"><RotateCcw size={16} /></button>}<button type="button" className="tm-ibtn" onClick={onClose} aria-label="Close (Esc)"><X size={18} /></button></>} />
        <ProductPopupTabs ariaLabel="Sections" tabs={tabs.map(tab => ({ id: tab.key, label: tab.label, icon: tab.icon, badge: tab.count !== undefined && tab.count !== 0 ? tab.count : undefined }))} active={activeTab} onChange={onTab}>{tabsEnd}</ProductPopupTabs>
        <div className="min-h-0 flex-1 overflow-auto p-5">{children}</div>
        {footer && <div className="shrink-0 border-t border-dark-border px-5 py-2">{footer}</div>}
      </div>
    </div>, document.body,
  );
  return createPortal(
    <div className="tm-e tm-modal" style={{ left: "var(--tdo-sidebar-w, 60px)", zIndex: 90 + depth }}>
      <div className="tm-mback" onClick={onClose} aria-hidden />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={ariaLabel} tabIndex={-1} className="tm-mpanel outline-none"
        style={{ width, height }}>
        {RESIZE_HANDLES.map(({ dir, className }) => (
          <span key={dir} aria-hidden onPointerDown={(e) => start(e, dir)} className={`absolute z-10 hidden touch-none sm:block ${className}`} />
        ))}
        <PopupHeader navigation={leading} crumbs={crumbs} kind={kind} title={title} review={review}
          actions={<>{actions}{chosen && <button type="button" className="tm-ibtn" onClick={reset} aria-label="Reset size" title="Reset size"><RotateCcw size={16} /></button>}<button type="button" className="tm-ibtn" onClick={onClose} aria-label="Close (Esc)"><X size={18} /></button></>} />
        {!tabsHidden && <nav className="tm-ptabs" role="tablist" aria-label="Sections">
          {tabs.map((tab) => (
            <button key={tab.key} type="button" role="tab" aria-selected={activeTab === tab.key} className={activeTab === tab.key ? "on" : ""}
              onClick={() => onTab(tab.key)}>
              <ProductTabIcon label={tab.label} icon={tab.icon} />{tab.label}{tab.count !== undefined && tab.count !== 0 && <span className="tm-n">{tab.count}</span>}
            </button>
          ))}
          {tabsEnd}
        </nav>}
        <div className="tm-ptbody" role="tabpanel">{children}</div>
        {footer}
      </div>
    </div>,
    document.body,
  );
}

const SIZE_KEY = "tdo.task_management.popupSize.v1";
type Size = { w: number; h: number };

/** Drag any edge or corner to resize (as in the W List pop-up); the size is
 *  remembered per browser and Reset goes back to the default box. */
function usePopupSize(panel: RefObject<HTMLDivElement | null>, storageKey: string) {
  const [chosen, setChosen] = useState<Size | null>(() => {
    try { const raw = JSON.parse(localStorage.getItem(storageKey) || "null"); return raw && typeof raw.w === "number" && typeof raw.h === "number" ? raw : null; } catch { return null; }
  });
  useEffect(() => {
    try { if (chosen) localStorage.setItem(storageKey, JSON.stringify(chosen)); else localStorage.removeItem(storageKey); } catch { /* private mode */ }
  }, [chosen, storageKey]);
  const start = useCallback((event: ReactPointerEvent, dir: Dir) => {
    event.preventDefault();
    event.stopPropagation();
    const box = panel.current;
    if (!box) return;
    const startX = event.clientX, startY = event.clientY, startW = box.offsetWidth, startH = box.offsetHeight;
    // The box is centred, so one edge moving means both sides move: doubled delta.
    const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
    const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;
    let next = { w: startW, h: startH };
    let frame = 0;
    const paint = () => { frame = 0; box.style.width = `${next.w}px`; box.style.height = `${next.h}px`; };
    const onMove = (e: PointerEvent) => {
      next = {
        w: Math.max(560, Math.min(window.innerWidth - 24, startW + (e.clientX - startX) * dx)),
        h: Math.max(420, Math.min(window.innerHeight - 24, startH + (e.clientY - startY) * dy)),
      };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setChosen(next);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [panel]);
  const reset = useCallback(() => {
    setChosen(null);
    panel.current?.style.removeProperty("width");
    panel.current?.style.removeProperty("height");
  }, [panel]);
  return { chosen, start, reset };
}
