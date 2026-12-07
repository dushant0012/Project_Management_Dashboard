import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Shows a whole Board inside a narrow frame without scrolling: the board keeps its own width and is
 * scaled down to fit the frame (never up), and the frame takes the scaled height. Used by the Customize preview.
 */
export function BoardFit({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ scale: 1, height: 0 });

  useLayoutEffect(() => {
    const f = frame.current;
    const i = inner.current;
    if (!f || !i) return undefined;
    const measure = () => {
      const w = i.scrollWidth || i.offsetWidth;
      const h = i.offsetHeight;
      const scale = w > 0 ? Math.min(1, f.clientWidth / w) : 1;
      setFit((cur) => (Math.abs(cur.scale - scale) < 0.005 && Math.abs(cur.height - h * scale) < 1 ? cur : { scale, height: h * scale }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(f);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={frame} style={{ width: "100%", height: fit.height || undefined, overflow: "hidden" }}>
      <div ref={inner} style={{ width: "max-content", transform: `scale(${fit.scale})`, transformOrigin: "top left" }}>{children}</div>
    </div>
  );
}
