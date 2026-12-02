import { useCallback, useRef } from "react";

const visibleActive = (root: HTMLElement) => {
  const rows = [...root.querySelectorAll<HTMLElement>(".tdo-nav-active")].filter(row => !row.closest('[class*="grid-rows-[0fr]"]'));
  return rows[rows.length - 1] ?? null; // A selected sub-tab wins over its parent tab.
};

/** Ref for a side panel: its selected-tab box glides from the old row to the new one. */
export function useNavBoxSlide() {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback((root: HTMLElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!root) return;
    let current = visibleActive(root);
    let rect = current?.getBoundingClientRect() ?? null;
    let ghost: HTMLDivElement | null = null;

    const slide = (row: HTMLElement, from: DOMRect) => {
      ghost?.remove();
      const box = document.createElement("div");
      ghost = box;
      const to = row.getBoundingClientRect();
      box.className = "tdo-nav-ghost";
      box.style.cssText = `left:${to.left}px;top:${to.top}px;width:${to.width}px;height:${to.height}px`;
      document.body.append(box);
      row.classList.add("tdo-nav-moving");
      const done = () => { row.classList.remove("tdo-nav-moving"); box.remove(); if (ghost === box) ghost = null; };
      // Transform only: it runs off the main thread, so a heavy page render cannot make it stutter.
      const animation = box.animate([
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` },
        { transform: "none" },
      ], { duration: 460, easing: "cubic-bezier(.22, 1, .36, 1)" });
      animation.onfinish = done;
      animation.oncancel = done;
      window.setTimeout(done, 600); // Backstop: a finish event can be lost while the page re-renders.
    };

    const hidden = () => root.getAttribute("aria-hidden") === "true" || getComputedStyle(root).visibility === "hidden";
    const observer = new MutationObserver(() => {
      // A hover panel closing must take the gliding box with it, not leave it floating on the page.
      if (hidden()) { ghost?.getAnimations().forEach(a => a.cancel()); ghost?.remove(); ghost = null; }
      const row = visibleActive(root);
      if (row === current) return;
      const from = current?.isConnected ? current.getBoundingClientRect() : rect;
      current = row;
      rect = row?.getBoundingClientRect() ?? null;
      if (row && from?.height && !hidden() && !matchMedia("(prefers-reduced-motion: reduce)").matches) slide(row, from);
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "aria-hidden"] });
    cleanup.current = () => { observer.disconnect(); ghost?.remove(); };
  }, []);
}
