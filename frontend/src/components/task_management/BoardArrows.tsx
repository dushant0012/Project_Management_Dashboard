import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export function useRevealBoardColumn(strip: RefObject<HTMLDivElement | null>, columns: readonly { key: string }[]) {
  const [key, reveal] = useState<string | null>(null);
  useLayoutEffect(() => {
    const board = strip.current;
    if (!board || !key) return;
    const column = board.querySelector(`[data-board-column="${CSS.escape(key)}"]`);
    if (!column) return;
    const start = board.getBoundingClientRect().left + board.clientLeft;
    const end = start + board.clientWidth;
    const bounds = column.getBoundingClientRect();
    const offset = bounds.right > end ? bounds.right - end : Math.min(0, bounds.left - start);
    if (offset) board.scrollBy({ left: offset, behavior: "instant" });
    reveal(null);
  }, [strip, key, columns]);
  return reveal;
}

export function BoardArrows({ strip }: { strip: RefObject<HTMLDivElement | null> }) {
  const [edge, setEdge] = useState({ start: true, end: true });
  useEffect(() => {
    const board = strip.current;
    if (!board) return;
    const update = () => setEdge({ start: board.scrollLeft <= 2, end: board.scrollLeft + board.clientWidth >= board.scrollWidth - 2 });
    const resize = new ResizeObserver(update);
    const observeColumns = () => {
      resize.disconnect();
      resize.observe(board);
      for (const column of board.children) resize.observe(column);
      update();
    };
    const mutation = new MutationObserver(observeColumns);
    mutation.observe(board, { childList: true });
    board.addEventListener("scroll", update, { passive: true });
    observeColumns();
    return () => {
      board.removeEventListener("scroll", update);
      mutation.disconnect();
      resize.disconnect();
    };
  }, [strip]);

  if (edge.start && edge.end) return null;
  const scroll = (dir: number) => strip.current?.scrollBy({ left: dir * 328 });
  return (
    <div className="tm-karrows">
      <button type="button" aria-label="Scroll board left" disabled={edge.start} onClick={() => scroll(-1)}><ChevronLeft size={16} /></button>
      <button type="button" aria-label="Scroll board right" disabled={edge.end} onClick={() => scroll(1)}><ChevronRight size={16} /></button>
    </div>
  );
}
