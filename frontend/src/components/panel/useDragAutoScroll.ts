import { useEffect } from "react";

/* ── Auto-scroll while dragging a tool ─────────────────────────────────────
 * A popup is taller than its viewport, so the gap you want is often off-screen
 * when the drag starts. HTML5 drag-and-drop does not scroll for you: the
 * pointer simply stops at the edge and the drop you wanted is unreachable.
 *
 * While a widget drag is in flight this nudges whatever scroller the pointer is
 * over, in the direction of the nearer edge. Deliberately gentle and speed-
 * capped — a fast auto-scroll overshoots the very section the reader was aiming
 * for, and they have to fight it back. It accelerates only within the last
 * `EDGE` pixels, so ordinary dragging through the middle never scrolls at all.
 */

const EDGE = 72;        // how close to an edge before it starts
const MAX_STEP = 14;    // px per frame at the very edge — slow on purpose

/** The nearest ancestor that can actually scroll vertically. */
function scrollableAt(x: number, y: number): HTMLElement | null {
  let el = document.elementFromPoint(x, y) as HTMLElement | null;
  while (el && el !== document.body) {
    const style = getComputedStyle(el);
    const scrolls = /(auto|scroll|overlay)/.test(style.overflowY);
    if (scrolls && el.scrollHeight > el.clientHeight + 1) return el;
    el = el.parentElement;
  }
  return null;
}

export function useDragAutoScroll() {
  useEffect(() => {
    let active = false;
    let frame = 0;
    let pointerY = 0;
    let pointerX = 0;

    const step = () => {
      frame = 0;
      if (!active) return;
      const target = scrollableAt(pointerX, pointerY);
      if (target) {
        const box = target.getBoundingClientRect();
        const fromTop = pointerY - box.top;
        const fromBottom = box.bottom - pointerY;
        let dy = 0;
        // Ramp with proximity, so it eases in rather than lurching.
        if (fromTop < EDGE) dy = -MAX_STEP * (1 - Math.max(0, fromTop) / EDGE);
        else if (fromBottom < EDGE) dy = MAX_STEP * (1 - Math.max(0, fromBottom) / EDGE);
        if (dy) target.scrollTop += dy;
      }
      frame = requestAnimationFrame(step);
    };

    const onDragOver = (e: DragEvent) => {
      if (!active) return;
      pointerX = e.clientX;
      pointerY = e.clientY;
      if (!frame) frame = requestAnimationFrame(step);
    };

    const onStart = (e: DragEvent) => {
      const types = e.dataTransfer ? Array.from(e.dataTransfer.types) : [];
      // `setData` lowercases its format per spec — never compare case-sensitively.
      if (!types.some(t => t.toLowerCase() === "widgetid")) return;
      active = true;
    };

    const onStop = () => {
      active = false;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };

    window.addEventListener("dragstart", onStart);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragend", onStop);
    window.addEventListener("drop", onStop);
    return () => {
      onStop();
      window.removeEventListener("dragstart", onStart);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragend", onStop);
      window.removeEventListener("drop", onStop);
    };
  }, []);
}
