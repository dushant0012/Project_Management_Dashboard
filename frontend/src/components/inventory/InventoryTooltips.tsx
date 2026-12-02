import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// One tooltip and one set of delegated listeners for the entire scrolling table.
export function InventoryTooltips() {
  const marker = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const content = anchor?.dataset.inventoryTooltip;
  useEffect(() => {
    const root = marker.current?.closest(".inventory-workspace");
    if (!root) return;
    const inside = (node: Node) => root.contains(node) || node instanceof Element && Boolean(
      node.closest(".inventory-modal") || node.closest(".inventory-workspace-toolbar")?.getAttribute("data-inventory-workspace") === root.getAttribute("data-inventory-workspace")
    );
    let native: { element: HTMLElement; title: string } | null = null;
    const restore = () => {
      if (!native) return;
      native.element.setAttribute("title", native.title);
      delete native.element.dataset.inventoryTooltip;
      native = null;
    };
    const show = (event: Event) => {
      if (!(event.target instanceof Node) || !inside(event.target)) { restore(); setAnchor(null); return; }
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-inventory-tooltip], [title]") : null;
      if (native?.element !== target) restore();
      // Shared toolbar controls retain native hints elsewhere in the app.
      if (target?.title && !target.dataset.inventoryTooltip) {
        native = { element: target, title: target.title };
        target.dataset.inventoryTooltip = target.title;
        target.removeAttribute("title");
      }
      setAnchor(target?.dataset.inventoryTooltip ? target : null);
    };
    const hide = () => { restore(); setAnchor(null); };
    const leave = (event: Event) => {
      const next = (event as MouseEvent).relatedTarget;
      if (!(next instanceof Node) || !inside(next)) hide();
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    document.addEventListener("mouseover", show);
    document.addEventListener("focusin", show);
    document.addEventListener("mouseout", leave);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", key, true);
    return () => {
      restore();
      document.removeEventListener("mouseover", show);
      document.removeEventListener("focusin", show);
      document.removeEventListener("mouseout", leave);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (!anchor || !bubble.current || !content) return;
    const rect = anchor.getBoundingClientRect();
    const tip = bubble.current.getBoundingClientRect();
    setPosition({ left: Math.max(8, Math.min(rect.left + (rect.width - tip.width) / 2, window.innerWidth - tip.width - 8)),
      top: rect.top - tip.height >= 16 ? rect.top - tip.height - 8 : Math.min(rect.bottom + 8, window.innerHeight - tip.height - 8) });
    const previous = anchor.getAttribute("aria-describedby");
    anchor.setAttribute("aria-describedby", [previous, id].filter(Boolean).join(" "));
    return () => { if (previous) anchor.setAttribute("aria-describedby", previous); else anchor.removeAttribute("aria-describedby"); };
  }, [anchor, content, id]);
  return <><span ref={marker} hidden />{content && createPortal(<div ref={bubble} id={id} role="tooltip"
    className="inventory-tooltip" style={position}>{content}</div>, document.body)}</>;
}
