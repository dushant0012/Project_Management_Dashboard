import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/**
 * Drag a Board card to another column with the mouse. Pointer events, not
 * HTML5 drag-and-drop: a card is mostly dropdown buttons, and the browser will
 * not start a native drag from a button. Press and move 6px to pick the card
 * up (a plain click still opens it or its dropdown); a copy follows the
 * pointer and the column under it lights up; release to drop, Escape to cancel.
 * Touch keeps scrolling the board; on phones the card's Status / List
 * dropdowns move it.
 */
export function useCardDrag({ enabled, onOver, onDrop }: {
  enabled: boolean;
  /** beforeId = the card it would land in front of (null = the end of that column). */
  onOver: (title: string | null, beforeId?: number | null) => void;
  onDrop: (title: string, taskId: number, beforeId?: number | null) => void;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const handlers = useRef({ onOver, onDrop });
  handlers.current = { onOver, onDrop };
  const cleanup = useRef<() => void>(() => undefined);
  useEffect(() => () => cleanup.current(), []);

  const start = useCallback((event: ReactPointerEvent<HTMLElement>, taskId: number) => {
    if (!enabled || event.button !== 0 || event.pointerType === "touch") return;
    const card = event.currentTarget;
    const startX = event.clientX, startY = event.clientY;
    let ghost: HTMLElement | null = null;
    let over: string | null = null;
    let offsetX = 0, offsetY = 0, zoom = 1;

    const columnEl = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("[data-col]") as HTMLElement | null;
    const columnAt = (x: number, y: number) => columnEl(x, y)?.dataset.col ?? null;
    // The first card in that column whose middle is below the pointer; none = drop at the end.
    const beforeAt = (x: number, y: number) => {
      const col = columnEl(x, y);
      if (!col) return null;
      for (const el of col.querySelectorAll<HTMLElement>("[data-task-id]")) {
        if (Number(el.dataset.taskId) === taskId) continue;
        const r = el.getBoundingClientRect();
        if (y < r.top + r.height / 2) return Number(el.dataset.taskId);
      }
      return null;
    };
    let before: number | null = null;
    const move = (e: PointerEvent) => {
      if (!ghost) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
        const rect = card.getBoundingClientRect();
        offsetX = startX - rect.left;
        offsetY = startY - rect.top;
        ghost = card.cloneNode(true) as HTMLElement;
        ghost.classList.add("tm-kghost");
        // The page may be scaled with CSS zoom (Task Management renders at 90%): place the ghost in unscaled px.
        zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        Object.assign(ghost.style, { width: `${rect.width / zoom}px`, left: "0px", top: "0px" });
        (card.closest(".tm-e") ?? document.body).appendChild(ghost);
        document.body.classList.add("tm-dragging");
        setDragging(taskId);
      }
      e.preventDefault();
      ghost.style.transform = `translate(${(e.clientX - offsetX) / zoom}px, ${(e.clientY - offsetY) / zoom}px) rotate(2deg)`;
      const next = columnAt(e.clientX, e.clientY);
      const nextBefore = next ? beforeAt(e.clientX, e.clientY) : null;
      if (next !== over || nextBefore !== before) { over = next; before = nextBefore; handlers.current.onOver(next, nextBefore); }
    };
    const finish = (x: number, y: number, drop: boolean) => {
      const lifted = Boolean(ghost);
      cleanup.current();
      if (!lifted) return;
      // The click that follows a drag must not open the card.
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      const target = drop ? columnAt(x, y) : null;
      if (target) handlers.current.onDrop(target, taskId, beforeAt(x, y));
    };
    const up = (e: PointerEvent) => finish(e.clientX, e.clientY, true);
    const cancel = () => finish(0, 0, false);
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && ghost) { e.stopPropagation(); cancel(); } };
    cleanup.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      ghost?.remove();
      ghost = null;
      document.body.classList.remove("tm-dragging");
      setDragging(null);
      handlers.current.onOver(null);
      cleanup.current = () => undefined;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  }, [enabled]);

  return { dragging, start };
}
