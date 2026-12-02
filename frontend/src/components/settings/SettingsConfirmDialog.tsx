import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, RefreshCw, X } from "lucide-react";

let scrollLockCount = 0;
let previousBodyOverflow = "";

export function useSettingsBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (scrollLockCount === 0) previousBodyOverflow = document.body.style.overflow;
    scrollLockCount += 1;
    document.body.style.overflow = "hidden";
    return () => {
      scrollLockCount = Math.max(0, scrollLockCount - 1);
      if (scrollLockCount === 0) document.body.style.overflow = previousBodyOverflow;
    };
  }, [active]);
}

type SettingsConfirmDialogProps = {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
};

export default function SettingsConfirmDialog({
  title, description, children, confirmLabel = "Delete", cancelLabel = "Cancel",
  busy, error, onConfirm, onClose,
}: SettingsConfirmDialogProps) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const current = useRef({ busy, onClose });
  current.current = { busy, onClose };
  useSettingsBodyScrollLock(true);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusSafeControl = () => {
      if (cancelRef.current && !cancelRef.current.disabled) cancelRef.current.focus();
      else panelRef.current?.focus();
    };
    const frame = window.requestAnimationFrame(focusSafeControl);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!current.current.busy) current.current.onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const controls = [...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter(node => !node.closest("[inert]") && node.getClientRects().length > 0);
      if (!controls.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active) || active === panel || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target)) focusSafeControl();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn);
      if (previousFocus?.isConnected) previousFocus.focus();
      else document.querySelector<HTMLElement>('.settings-page [role="tab"][aria-selected="true"]')?.focus();
    };
  }, []);

  const close = () => { if (!current.current.busy) current.current.onClose(); };

  return createPortal(
    <div className="settings-surface fixed inset-0 z-[10010] flex items-center justify-center p-4">
      <div aria-hidden="true" className="absolute inset-0" style={{ backgroundColor: "rgb(var(--settings-shadow) / .56)" }} onClick={close} />
      <div ref={panelRef} role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined} aria-busy={busy} tabIndex={-1} className="relative flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-md border border-dark-border2 bg-dark-bg2 shadow-2xl focus:outline-none">
        <div className="flex items-center justify-between gap-3 border-b border-dark-border px-4 py-3">
          <span className="settings-heading" data-tone="neutral"><AlertTriangle size={16} /> Confirm deletion</span>
          <button type="button" onClick={close} disabled={busy} aria-label="Close confirmation" className="settings-secondary h-8 w-8 !p-1.5"><X size={16} /></button>
        </div>
        <div className="space-y-3 overflow-y-auto p-4">
          <h2 id={`${id}-title`} className="break-words text-base font-semibold leading-snug text-dark-text">{title}</h2>
          {description && <div id={`${id}-description`} className="text-[13px] leading-relaxed text-dark-text2">{description}</div>}
          {children}
          {error && <p role="alert" className="settings-tone-danger rounded-md border px-3 py-2 text-[13px] leading-relaxed">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-dark-border bg-dark-bg3/30 px-4 py-3">
          <button ref={cancelRef} type="button" disabled={busy} onClick={close} className="settings-secondary">{cancelLabel}</button>
          <button type="button" disabled={busy} onClick={() => { if (!current.current.busy) onConfirm(); }} className="settings-danger" aria-busy={busy}>{busy && <RefreshCw size={14} />}{busy ? "Deleting…" : confirmLabel}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
