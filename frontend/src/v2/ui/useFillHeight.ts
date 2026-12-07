import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * Lets a board or sheet use the rest of the screen below it, and no more: --fill is the height from where the
 * element starts to the bottom of the window. A fixed "screen minus 300px" left a gap whenever the cards above
 * were not shown. `watch` = anything that changes what sits above it (rows loaded, a view switched).
 */
export function useFillHeight(gap = 24, ...watch: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const [fill, setFill] = useState<number | null>(null);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // The nearest ancestor that scrolls; its scroll position is added back so scrolling the page never changes the answer.
    let parent: HTMLElement | null = el.parentElement;
    while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
    const scrolled = parent ? parent.scrollTop : window.scrollY;
    const top = el.getBoundingClientRect().top + scrolled - (parent ? parent.getBoundingClientRect().top - parent.clientTop : 0);
    const room = (parent ? parent.clientHeight : window.innerHeight) - top - gap;
    setFill(Math.max(320, Math.round(room)));
  }, [gap]);

  useEffect(() => {
    measure();
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    const ro = new ResizeObserver(onResize);
    if (ref.current?.parentElement) ro.observe(ref.current.parentElement);
    return () => { window.removeEventListener("resize", onResize); ro.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, ...watch]);

  const style = (fill ? { ["--fill" as string]: `${fill}px` } : undefined) as CSSProperties | undefined;
  return { ref, style };
}
