import { PopupHeader } from "../ui/PopupHeader";
import { useDialogAppearance } from "../ui/DialogAppearance";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/* Shared shell for the panel's two pop-ups.

   Entry animation is a mounted flag plus a transition rather than a keyframe,
   so it needs nothing added to index.css — a file three other people are
   editing this week. */
export function Modal({
  title,
  subtitle,
  onClose,
  width = 880,
  footer,
  children,
  formDialog = false,
  busy = false,
  ariaLabel,
  workspace = false,
  headerActions,
  toolbar,
  maxHeight,
  height,
}: {
  title: React.ReactNode;
  subtitle?: string;
  onClose: () => void;
  width?: number;
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** Opt-in form behavior; existing panel pickers keep their original shell. */
  formDialog?: boolean;
  busy?: boolean;
  ariaLabel?: string;
  /** Keep dashboard workspaces between the live navigation and Tools rails. */
  workspace?: boolean;
  headerActions?: React.ReactNode;
  toolbar?: React.ReactNode;
  maxHeight?: string;
  /** Workspace dialogs only: overrides the default min(880px, 86dvh) window height. */
  height?: string;
}) {
  const appearance = useDialogAppearance();
  const [shown, setShown] = useState(false);
  const pressedOutside = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const current = useRef({ busy, onClose });
  current.current = { busy, onClose };
  const close = () => { if (!formDialog || !current.current.busy) current.current.onClose(); };

  useEffect(() => {
    if (!workspace) return;
    window.dispatchEvent(new CustomEvent("tdo:dialog-open"));
    return () => { window.dispatchEvent(new CustomEvent("tdo:dialog-close")); };
  }, [workspace]);

  useEffect(() => {
    if (formDialog) return;
    const raf = requestAnimationFrame(() => setShown(true));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !panelRef.current?.querySelector('[data-dropdown-trigger][aria-expanded="true"]')) onClose();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, formDialog]);

  useEffect(() => {
    if (!formDialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusSafeControl = () => {
      if (closeRef.current && !closeRef.current.disabled) closeRef.current.focus();
      else panelRef.current?.focus();
    };
    const frame = requestAnimationFrame(() => { setShown(true); focusSafeControl(); });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const isRail = (node: EventTarget | null) => workspace && node instanceof HTMLElement && Boolean(
      node.closest("[data-tdo-sidebar], .tdo-sidebar-collapse-toggle, [data-panel-host]"),
    );
    const isOwnedDropdown = (node: EventTarget | null) => {
      const owner = node instanceof Element ? node.closest<HTMLElement>("[data-dropdown-owner]")?.dataset.dropdownOwner : undefined;
      return Boolean(owner && panelRef.current?.querySelector(`[data-dropdown-trigger="${CSS.escape(owner)}"]`));
    };
    const onKey = (event: KeyboardEvent) => {
      // Rails remain interactive; their controls own keyboard events while focused.
      if (isRail(document.activeElement)) return;
      if (isOwnedDropdown(event.target)) return;
      if (event.key === "Escape") {
        if (panelRef.current?.querySelector('[data-dropdown-trigger][aria-expanded="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (!current.current.busy) current.current.onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const controls = [...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])' + (workspace ? ", summary" : ""),
      )].filter(node => !node.closest("[inert]") && node.getClientRects().length > 0);
      if (!controls.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = controls[0], last = controls[controls.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active) || active === panel || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!isRail(event.target) && !isOwnedDropdown(event.target) && event.target instanceof Node && !panelRef.current?.contains(event.target)) focusSafeControl();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocusIn);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [formDialog, workspace]);

  return createPortal(
    <div
      style={{ ...(workspace ? { left: "var(--tdo-sidebar-w, 60px)", right: "var(--tdo-right-panel-w, 0px)" } : {}), ...(appearance === "inventory" ? { zIndex: 10100 } : {}) }}
      className={`${appearance === "inventory" ? "inventory-modal" : ""} fixed ${workspace ? "inset-y-0 z-[91] p-2 sm:p-3" : "inset-0 z-[999] p-4"} flex items-center justify-center transition-opacity duration-200 ${shown ? "opacity-100" : "opacity-0"
        } ${formDialog ? "motion-reduce:transition-none" : ""}`}
      onClick={formDialog ? event => event.stopPropagation() : undefined}
      onMouseDown={(e) => { if (e.target === e.currentTarget) pressedOutside.current = true; }}
      onMouseUp={(e) => {
        /* Both the press AND the release must be outside. Closing on mousedown
           alone dismisses the dialog when a text selection that began inside it
           happens to end out here. */
        if (pressedOutside.current && e.target === e.currentTarget) close();
        pressedOutside.current = false;
      }}
    >
      {/* Purely decorative, and therefore `pointer-events-none`.
          THE BUG: click-outside is handled on the container above via
          `e.target === e.currentTarget`, but this backdrop is a CHILD covering
          the entire area — so every click outside the dialog landed on IT, the
          identity check failed, and the picker simply would not close. It has
          to let clicks through to the element that owns the behaviour. */}
      <div className={`pointer-events-none absolute inset-0 ${formDialog ? "tdo-dialog-scrim" : "bg-slate-900/45 backdrop-blur-[3px] dark:bg-black/65"}`} />

      <div
        ref={formDialog ? panelRef : undefined}
        role="dialog"
        aria-modal={workspace ? "false" : "true"}
        aria-label={ariaLabel || (typeof title === "string" ? title : undefined)}
        aria-busy={formDialog ? busy : undefined}
        tabIndex={formDialog ? -1 : undefined}
        style={{ width, maxWidth: "100%", ...(workspace ? { height: height ?? "min(880px, 86dvh)", maxHeight: "100%" } : {}), ...(maxHeight ? { maxHeight } : {}) }}
        className={`relative flex ${workspace ? "min-h-0 min-w-0" : "max-h-[86vh]"} flex-col overflow-hidden ${formDialog ? "rounded-md focus:outline-none motion-reduce:transition-none" : "rounded-2xl"} border border-dark-border2 bg-dark-bg2 shadow-2xl transition-all duration-200 ${shown ? "translate-y-0 scale-100 opacity-100" : "translate-y-2 scale-[.985] opacity-0"
          }`}
      >
        <PopupHeader review={{ kind: "dialog", label: "Dialog" }} crumbs={ariaLabel || (typeof title === "string" ? title : "Details")}
          title={<h2 className="tm-ttl">{title}</h2>} subtitle={subtitle}
          actions={<>
          {headerActions}
          <button
            ref={formDialog ? closeRef : undefined}
            type={formDialog ? "button" : undefined}
            disabled={formDialog ? busy : undefined}
            onClick={formDialog ? close : onClose}
            aria-label="Close"
            className={formDialog ? `ml-auto grid ${workspace ? "h-11 w-11" : "h-9 w-9"} shrink-0 cursor-pointer place-items-center rounded-md text-dark-text2 transition-colors duration-150 hover:bg-dark-bg3 hover:text-dark-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dark-accent disabled:cursor-not-allowed disabled:opacity-50` : "ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-lg text-dark-text3 transition-colors hover:bg-dark-bg3 hover:text-dark-text"}
          >
            <X className="h-4 w-4" />
          </button>
          </>} />

        {toolbar && <div className={`min-w-0 shrink-0${workspace ? " px-4 pt-3 sm:px-5" : ""}`}>{toolbar}</div>}

        <div className={`min-h-0 flex-1 overflow-y-auto${workspace ? " min-w-0 overflow-x-hidden overscroll-contain" : ""}`}>{children}</div>

        {footer && (
          <footer className="flex shrink-0 items-center gap-2 border-t border-dark-border bg-dark-bg2 px-5 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
