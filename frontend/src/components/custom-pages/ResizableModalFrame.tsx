import React, { useEffect, useRef, useState } from "react";

type ResizeEdge = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
type FrameLayout = { left: number; top: number; width: number; height: number };

type Props = {
  children: React.ReactNode;
  className?: string;
  defaultWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
};

const HANDLE_CLASSES: Record<ResizeEdge, string> = {
  n: "left-3 right-3 top-0 h-2 cursor-n-resize",
  ne: "right-0 top-0 h-4 w-4 cursor-ne-resize",
  e: "bottom-3 right-0 top-3 w-2 cursor-e-resize",
  se: "bottom-0 right-0 h-4 w-4 cursor-se-resize",
  s: "bottom-0 left-3 right-3 h-2 cursor-s-resize",
  sw: "bottom-0 left-0 h-4 w-4 cursor-sw-resize",
  w: "bottom-3 left-0 top-3 w-2 cursor-w-resize",
  nw: "left-0 top-0 h-4 w-4 cursor-nw-resize",
};

export function ResizableModalFrame({
  children,
  className = "",
  defaultWidth = 920,
  defaultHeight = 760,
  minWidth = 560,
  minHeight = 420,
}: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<FrameLayout | null>(null);

  useEffect(() => {
    const keepInsideViewport = () => setLayout(current => {
      const parent = frameRef.current?.parentElement?.getBoundingClientRect();
      if (!current || !parent) return current;
      const padding = 12;
      const width = Math.min(current.width, Math.max(240, parent.width - padding * 2));
      const height = Math.min(current.height, Math.max(280, parent.height - padding * 2));
      return {
        width,
        height,
        left: Math.min(Math.max(padding, current.left), Math.max(padding, parent.width - width - padding)),
        top: Math.min(Math.max(padding, current.top), Math.max(padding, parent.height - height - padding)),
      };
    });
    window.addEventListener("resize", keepInsideViewport);
    return () => window.removeEventListener("resize", keepInsideViewport);
  }, [minHeight, minWidth]);

  const beginResize = (edge: ResizeEdge) => (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const frame = frameRef.current;
    const parent = frame?.parentElement;
    if (!frame || !parent) return;
    const frameRect = frame.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    const start = {
      left: frameRect.left - parentRect.left,
      top: frameRect.top - parentRect.top,
      right: frameRect.right - parentRect.left,
      bottom: frameRect.bottom - parentRect.top,
      x: event.clientX,
      y: event.clientY,
    };
    const padding = 12;
    const effectiveMinWidth = Math.min(minWidth, Math.max(240, parentRect.width - padding * 2));
    const effectiveMinHeight = Math.min(minHeight, Math.max(280, parentRect.height - padding * 2));
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      let left = start.left;
      let right = start.right;
      let top = start.top;
      let bottom = start.bottom;
      if (edge.includes("w")) left = Math.min(Math.max(padding, start.left + dx), right - effectiveMinWidth);
      if (edge.includes("e")) right = Math.max(Math.min(parentRect.width - padding, start.right + dx), left + effectiveMinWidth);
      if (edge.includes("n")) top = Math.min(Math.max(padding, start.top + dy), bottom - effectiveMinHeight);
      if (edge.includes("s")) bottom = Math.max(Math.min(parentRect.height - padding, start.bottom + dy), top + effectiveMinHeight);
      setLayout({ left, top, width: right - left, height: bottom - top });
    };
    const onEnd = () => {
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  return <div
    ref={frameRef}
    role="dialog"
    aria-modal="true"
    className={`relative flex flex-col overflow-hidden ${className}`}
    style={layout
      ? { position: "absolute", left: layout.left, top: layout.top, width: layout.width, height: layout.height }
      : { width: `min(${defaultWidth}px, 100%)`, height: `min(${defaultHeight}px, calc(100vh - 48px))` }}
  >
    {children}
    {(Object.keys(HANDLE_CLASSES) as ResizeEdge[]).map(edge => <div
      key={edge}
      aria-hidden="true"
      onPointerDown={beginResize(edge)}
      className={`absolute z-[120] touch-none ${HANDLE_CLASSES[edge]}`}
    />)}
  </div>;
}
