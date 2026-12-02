/* ── Auto-scroll while dragging a card ─────────────────────────────────────
 * A board is taller than the window it is read through, so a card is
 * regularly picked up near the bottom of the view and wanted somewhere below
 * it. Without this the drag simply stops at the edge: the pointer cannot leave
 * the viewport, the page does not follow, and the only way down is to drop the
 * card, scroll, pick it up again, and repeat.
 *
 * Shared by both canvases (SOP Overview 1 & 2, W List Overview 1 & 2) because
 * it is the same gesture on all four — and because the tricky half is not the
 * scrolling, it is keeping the card under the pointer WHILE the surface moves
 * beneath it. That is the caller's `onScroll`: every pixel scrolled has to be
 * added to the card's board-space Y, or the card slides out from under the
 * cursor exactly as fast as the page moves.
 */

/** The nearest ancestor that actually scrolls. Not just "has overflow auto":
 *  an element styled to scroll but with nothing to scroll would swallow the
 *  search and leave the real scroller — usually the page itself — untouched. */
export function findScrollParent(node: HTMLElement | null): HTMLElement | null {
  let el = node?.parentElement ?? null;
  while (el) {
    const style = getComputedStyle(el);
    const canScrollY = /(auto|scroll|overlay)/.test(style.overflowY);
    if (canScrollY && el.scrollHeight > el.clientHeight + 1) return el;
    el = el.parentElement;
  }
  return null;
}

/** How close to an edge the pointer has to get, and the fastest it will go.
 *  Both are per-frame values: at 60fps the maximum is ~1000px a second, which
 *  crosses a tall board briskly without overshooting a target the moment the
 *  pointer strays near an edge. */
const EDGE = 72;
const MAX_STEP = 18;

export type EdgeAutoScroll = {
  /** Feed every pointermove. Starts or stops the scroll on its own. */
  point: (clientY: number) => void;
  stop: () => void;
};

/**
 * Scroll `scroller` (or the window, when there is no scrolling ancestor) while
 * the pointer sits within `EDGE` of its top or bottom, easing in with the
 * distance so a pointer resting just inside the zone crawls and one pinned at
 * the very edge moves fast.
 *
 * `onScroll` fires after each scrolled frame, with the pixels actually moved —
 * "actually" because a scroller already at its end moves zero, and a caller
 * that assumed the requested amount would drift the card by the difference.
 */
export function startEdgeAutoScroll(
  scroller: HTMLElement | null,
  onScroll: (deltaY: number) => void,
): EdgeAutoScroll {
  let frame = 0;
  let velocity = 0;

  const step = () => {
    frame = 0;
    if (!velocity) return;
    let moved: number;
    if (scroller) {
      const before = scroller.scrollTop;
      scroller.scrollTop = before + velocity;
      moved = scroller.scrollTop - before;
    } else {
      const before = window.scrollY;
      window.scrollBy(0, velocity);
      moved = window.scrollY - before;
    }
    if (moved) onScroll(moved);
    /* Stop pumping frames once the scroller has hit its end — otherwise this
       runs for the whole drag doing nothing sixty times a second. */
    if (moved) frame = requestAnimationFrame(step);
    else velocity = 0;
  };

  const point = (clientY: number) => {
    const rect = scroller
      ? scroller.getBoundingClientRect()
      : ({ top: 0, bottom: window.innerHeight } as DOMRect);

    const fromTop = clientY - rect.top;
    const fromBottom = rect.bottom - clientY;

    let next = 0;
    if (fromTop < EDGE) next = -Math.ceil(((EDGE - Math.max(fromTop, 0)) / EDGE) * MAX_STEP);
    else if (fromBottom < EDGE) next = Math.ceil(((EDGE - Math.max(fromBottom, 0)) / EDGE) * MAX_STEP);

    velocity = next;
    if (velocity && !frame) frame = requestAnimationFrame(step);
  };

  const stop = () => {
    velocity = 0;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  return { point, stop };
}
