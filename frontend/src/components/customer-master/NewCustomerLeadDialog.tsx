import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, X } from "lucide-react";
import { RESIZE_HANDLES, useResizableDialog } from "./useResizableDialog";

type Props = {
  title: string;
  store?: string;
  rowNumber: number;
  onClose: () => void;
  actions?: ReactNode;
  workPanel?: ReactNode;
  onCloseWorkPanel?: () => void;
  children: ReactNode;
};

// Leave at least 624px for lead details beside the widest Work panel and gap.
const SIDE_BY_SIDE_MIN_WIDTH = 1040;

export default function NewCustomerLeadDialog({ title, store, rowNumber, onClose, actions, workPanel, onCloseWorkPanel, children }: Props) {
  const dialog = useResizableDialog(true, "tdo.wlist.lead.dialogSize.v1");
  const [overlayWorkPanel, setOverlayWorkPanel] = useState(() => dialog.size.w < SIDE_BY_SIDE_MIN_WIDTH);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const workPanelRef = useRef<HTMLElement>(null);
  const workPanelOpen = Boolean(workPanel);
  const workPanelOpenRef = useRef(workPanelOpen);
  const overlayWorkPanelRef = useRef(overlayWorkPanel);
  const onCloseWorkPanelRef = useRef(onCloseWorkPanel);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  workPanelOpenRef.current = workPanelOpen;
  overlayWorkPanelRef.current = overlayWorkPanel;
  onCloseWorkPanelRef.current = onCloseWorkPanel;

  useEffect(() => {
    const panel = dialog.ref.current;
    if (!panel) return;
    // Watch the actual box: dragging it smaller must behave like a small screen.
    const updateLayout = () => setOverlayWorkPanel(panel.clientWidth < SIDE_BY_SIDE_MIN_WIDTH);
    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [dialog.ref]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    window.dispatchEvent(new CustomEvent("collapseToolPanel"));
    closeRef.current?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.key !== "Escape" && event.key !== "Tab")) return;
      const panel = dialog.ref.current;
      if (!panel || !(event.target instanceof Node) || !panel.contains(event.target)) return;

      // A work order opens in its own portal, sometimes before it takes focus.
      // Its keyboard events must never close or refocus the lead underneath it.
      const anotherModal = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
        .some(node => node !== panel && !panel.contains(node) && node.getClientRects().length > 0);
      if (anotherModal) return;

      // The shared Work panel also has an inline confirmation overlay.
      const nestedOverlay = Array.from(panel.querySelectorAll<HTMLElement>(".fixed.inset-0"))
        .find(node => node.getClientRects().length > 0);
      if (event.key === "Escape") {
        if (nestedOverlay) return;
        event.preventDefault();
        event.stopPropagation();
        if (workPanelOpenRef.current && onCloseWorkPanelRef.current) onCloseWorkPanelRef.current();
        else onCloseRef.current();
        return;
      }

      const focusRoot = nestedOverlay ?? (
        workPanelOpenRef.current && overlayWorkPanelRef.current && workPanelRef.current
          ? workPanelRef.current
          : panel
      );
      const focusable = Array.from(focusRoot.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter(node => node.tabIndex >= 0 && node.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (focusRoot !== panel && !focusRoot.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.dispatchEvent(new CustomEvent("tdo:dialog-close"));
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [dialog.ref]);

  useEffect(() => {
    if (!workPanelOpen) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    workPanelRef.current?.querySelector<HTMLButtonElement>('button[title="Close panel"]')?.focus({ preventScroll: true });
    return () => {
      // Closing the whole lead restores its row, rather than this inner trigger.
      if (dialog.ref.current?.isConnected && trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [workPanelOpen, dialog.ref]);

  const railOffsets = {
    left: "var(--tdo-sidebar-w, 60px)",
    right: "var(--tdo-right-panel-w, 0px)",
  };

  return createPortal(
    <>
      <div
        className="tdo-dialog-scrim fixed inset-y-0 z-[90] bg-slate-900/60 backdrop-blur-lg backdrop-saturate-150 transition-[left,right] duration-200 ease-out dark:bg-slate-950/75"
        style={railOffsets}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="fixed inset-y-0 z-[91] flex items-center justify-center p-2 sm:p-3 transition-[left,right] duration-200 ease-out"
        style={railOffsets}
        onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      >
        <div
          ref={dialog.ref}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={`new-customer-leads tdo-dialog-panel relative flex min-w-0 gap-4 ${dialog.resizing ? "" : "transition-[width,height] duration-150 ease-out"}`}
          style={{ width: dialog.size.w, height: dialog.size.h, maxWidth: "100%", maxHeight: "100%" }}
          onClick={event => event.stopPropagation()}
        >
          {RESIZE_HANDLES.map(handle => (
            <div
              key={handle.dir}
              onPointerDown={event => dialog.start(event, handle.dir)}
              className={`absolute z-30 ${handle.className}`}
              style={{ touchAction: "none" }}
              aria-hidden="true"
            />
          ))}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-dark-border bg-dark-bg2 shadow-2xl">
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-dark-border px-4 py-4 sm:px-5">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-text3">New Customer Lead</div>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
                    <h2 id={titleId} className="min-w-0 truncate text-sm font-bold text-dark-text" title={title}>{title}</h2>
                    {store && (
                      <span data-lead-tone="blue" className="lead-cell-pill inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold">
                        <span className="truncate">{store}</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[10px] font-medium tabular-nums text-dark-text3">Row {rowNumber}</div>
                </div>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {actions}
                {dialog.customized && (
                  <button
                    type="button"
                    onClick={dialog.reset}
                    title="Reset popup size"
                    aria-label="Reset popup size"
                    className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                  </button>
                )}
                <button
                  ref={closeRef}
                  type="button"
                  onClick={onClose}
                  title="Close (Esc)"
                  aria-label="Close lead details"
                  className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-dark-text3 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent"
                >
                  <X size={17} aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
          </div>
          {workPanel && (
            <aside
              ref={workPanelRef}
              role="region"
              aria-label="Lead work panel"
              className={`flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden rounded-md border border-dark-border2 bg-dark-bg2 shadow-2xl ${
                overlayWorkPanel
                  ? "absolute inset-y-2 right-2 z-20 w-[400px] max-w-[calc(100%-1rem)]"
                  : "relative w-[360px] 2xl:w-[400px]"
              }`}
            >
              {workPanel}
            </aside>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
