import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { anchoredPopoverPosition } from "./anchoredPopoverPosition";

/** A nested custom dropdown can be portalled outside its containing popover. */
export function isOwnedPopoverTarget(panel: HTMLElement | null, target: Element | null): boolean {
  if (!panel || !target) return false;
  if (panel.contains(target)) return true;
  const owner = target.closest<HTMLElement>("[data-dropdown-owner]")?.dataset.dropdownOwner;
  return Boolean(owner && Array.from(panel.querySelectorAll<HTMLElement>("[data-dropdown-trigger]")).some(trigger => trigger.dataset.dropdownTrigger === owner));
}

/** Keep menus outside scrolling tables and inside the viewport. */
export function AnchoredPopover({ anchorRef, children, width = 280, placement = "auto", align = "start", followAnchor = false, className = "", onClose, panelRef, initialFocusRef }: {
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  width?: number;
  placement?: "auto" | "bottom";
  align?: "start" | "end";
  followAnchor?: boolean;
  className?: string;
  onClose?: () => void;
  panelRef?: RefObject<HTMLDivElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = panelRef ?? ownRef;
  const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    if (position.position === "fixed") initialFocusRef?.current?.focus({ preventScroll: true });
  }, [position.position, initialFocusRef]);
  useLayoutEffect(() => {
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      // A page may set CSS zoom on <html> (Task Management / Audit render at 90%). The anchor's rect is
      // on-screen pixels while this panel's left/top get scaled again, so work in unscaled pixels.
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const anchor = zoom === 1 ? rect : { top: rect.top / zoom, bottom: rect.bottom / zoom, left: rect.left / zoom, right: rect.right / zoom, width: rect.width / zoom, height: rect.height / zoom };
      const height = Math.max(ref.current?.scrollHeight ?? 320, ref.current?.offsetHeight ?? 0);
      // Record dialogs can sit above 10000; their portalled menus must stay above them.
      let zIndex = 10000;
      for (let element = anchorRef.current; element; element = element.parentElement) {
        const parentZIndex = Number.parseInt(getComputedStyle(element).zIndex, 10);
        if (Number.isFinite(parentZIndex)) zIndex = Math.max(zIndex, parentZIndex + 1);
      }
      setPosition({
        position: "fixed", zIndex, overflowY: "auto",
        // clientWidth leaves out the page scrollbar, so a menu at the right edge never slides under it.
        ...anchoredPopoverPosition({ top: anchor.top, bottom: anchor.bottom, width: anchor.width, left: align === "end" ? anchor.left + anchor.width - Math.max(width, anchor.width) : anchor.left }, { width: (document.documentElement.clientWidth || window.innerWidth) / zoom, height: window.innerHeight / zoom }, height, width)
      });
    };
    update();
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (ref.current) resizeObserver?.observe(ref.current);
    const onScroll = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (isOwnedPopoverTarget(ref.current, target)) return;
      if (followAnchor) {
        const trigger = anchorRef.current;
        if (target && !target.contains(trigger)) return;
        const rect = trigger?.getBoundingClientRect();
        const clip = target?.getBoundingClientRect();
        if (rect && rect.right > Math.max(0, clip?.left ?? 0) && rect.left < Math.min(window.innerWidth, clip?.right ?? window.innerWidth)
          && rect.bottom > Math.max(0, clip?.top ?? 0) && rect.top < Math.min(window.innerHeight, clip?.bottom ?? window.innerHeight)) {
          update();
          return;
        }
      }
      if (onClose) onClose(); else update();
    };
    window.addEventListener("resize", update);
    window.addEventListener("scroll", onScroll, true);
    const dismiss = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node) && !isOwnedPopoverTarget(ref.current, event.target instanceof Element ? event.target : null)) onClose?.();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose?.(); };
    document.addEventListener("mousedown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("mousedown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [anchorRef, onClose, ref, width, placement, align, followAnchor]);
  return createPortal(<div ref={ref} style={position} className={className} onClick={event => event.stopPropagation()}>{children}</div>, document.body);
}
