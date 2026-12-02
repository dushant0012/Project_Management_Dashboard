import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type PropsWithChildren,
} from "react";
import type { WidgetSettings } from "./types";

export type ToolResizeSurface = "panel" | "attached" | "custom-tab";
type ResizeDirection = "bottom" | "left" | "right" | "bottom-right";

type ToolSize = {
  width?: number;
  height?: number;
};

type DragState = {
  pointerId: number;
  direction: ResizeDirection;
  startX: number;
  startY: number;
  startWidth: number;
  startHeight: number;
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
};

export type UseResizableOptions = {
  settings: WidgetSettings;
  onSettingsChange: (patch: WidgetSettings) => void;
  surface: ToolResizeSurface;
  enabled?: boolean;
  minHeight?: number;
  maxHeight?: number;
  minWidth?: number;
  saveDebounceMs?: number;
};

export type ResizableToolContainerProps = PropsWithChildren<
  UseResizableOptions & {
    className?: string;
    contentClassName?: string;
    ariaLabel?: string;
  }
>;

const DEFAULT_MIN_HEIGHT = 120;
const DEFAULT_MAX_HEIGHT = 1600;
const DEFAULT_MIN_WIDTH = 280;
const DEFAULT_SAVE_DEBOUNCE_MS = 300;
const KEYBOARD_STEP = 12;
const KEYBOARD_LARGE_STEP = 32;

const CURSORS: Record<ResizeDirection, CSSProperties["cursor"]> = {
  bottom: "ns-resize",
  left: "ew-resize",
  right: "ew-resize",
  "bottom-right": "nwse-resize",
};

export function clampToolDimension(value: number, min: number, max: number) {
  return Math.min(Math.max(value, Math.min(min, max)), max);
}

export function readToolDimension(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return clampToolDimension(value, min, max);
}

/**
 * Pointer-driven sizing kept separate from the wrapper markup so every host
 * gets identical drag math, clamping, reset, keyboard, and persistence rules.
 */
export function useResizable({
  settings,
  onSettingsChange,
  surface,
  enabled = true,
  minHeight = DEFAULT_MIN_HEIGHT,
  maxHeight = DEFAULT_MAX_HEIGHT,
  minWidth = DEFAULT_MIN_WIDTH,
  saveDebounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
}: UseResizableOptions) {
  const containerRef = useRef<HTMLDivElement>(null);
  const callbackRef = useRef(onSettingsChange);
  const dragRef = useRef<DragState | null>(null);
  const latestPointRef = useRef<{ x: number; y: number } | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<WidgetSettings | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [isResizing, setIsResizing] = useState(false);

  callbackRef.current = onSettingsChange;

  const storedHeight = readToolDimension(settings.customHeight, minHeight, maxHeight);
  const storedWidth = readToolDimension(settings.customWidth, minWidth, Number.MAX_SAFE_INTEGER);
  const [size, setSize] = useState<ToolSize>({ width: storedWidth, height: storedHeight });
  const allowHorizontalResize = surface !== "panel";

  useEffect(() => {
    if (dragRef.current) return;
    setSize({ width: storedWidth, height: storedHeight });
  }, [storedHeight, storedWidth]);

  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const patch = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (patch) callbackRef.current(patch);
  }, []);

  const queueSave = useCallback(
    (patch: WidgetSettings) => {
      pendingPatchRef.current = { ...(pendingPatchRef.current ?? {}), ...patch };
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(flushPendingSave, saveDebounceMs);
    },
    [flushPendingSave, saveDebounceMs],
  );

  const applyPointerPosition = useCallback(
    (clientX: number, clientY: number) => {
      const drag = dragRef.current;
      if (!drag) return;

      const deltaX = clientX - drag.startX;
      const deltaY = clientY - drag.startY;
      const next: ToolSize = {};

      if (drag.direction === "bottom" || drag.direction === "bottom-right") {
        next.height = Math.round(
          clampToolDimension(drag.startHeight + deltaY, drag.minHeight, drag.maxHeight),
        );
      }
      if (drag.direction === "right" || drag.direction === "bottom-right") {
        next.width = Math.round(
          clampToolDimension(drag.startWidth + deltaX, drag.minWidth, drag.maxWidth),
        );
      }
      if (drag.direction === "left") {
        next.width = Math.round(
          clampToolDimension(drag.startWidth - deltaX, drag.minWidth, drag.maxWidth),
        );
      }

      setSize((current) => ({ ...current, ...next }));
      queueSave({
        ...(next.height !== undefined ? { customHeight: next.height } : {}),
        ...(next.width !== undefined ? { customWidth: next.width } : {}),
      });
    },
    [queueSave],
  );

  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, direction: ResizeDirection) => {
      if (!enabled || (direction !== "bottom" && !allowHorizontalResize)) return;
      if (event.button !== 0) return;

      const element = containerRef.current;
      if (!element) return;

      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      dragCleanupRef.current?.();

      const rect = element.getBoundingClientRect();
      const parentWidth = element.parentElement?.getBoundingClientRect().width ?? window.innerWidth;
      const safeMaxWidth = Math.max(1, parentWidth);
      const safeMinWidth = Math.min(minWidth, safeMaxWidth);
      const viewportMaxHeight = Math.max(
        minHeight,
        Math.min(maxHeight, Math.floor(window.innerHeight * 0.9)),
      );

      dragRef.current = {
        pointerId: event.pointerId,
        direction,
        startX: event.clientX,
        startY: event.clientY,
        startWidth: rect.width,
        startHeight: rect.height,
        minWidth: safeMinWidth,
        maxWidth: safeMaxWidth,
        minHeight,
        maxHeight: viewportMaxHeight,
      };
      latestPointRef.current = { x: event.clientX, y: event.clientY };
      setIsResizing(true);

      const previousBodyUserSelect = document.body.style.userSelect;
      const previousBodyCursor = document.body.style.cursor;
      const previousRootCursor = document.documentElement.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = CURSORS[direction] ?? "default";
      document.documentElement.style.cursor = CURSORS[direction] ?? "default";

      const paintLatestPoint = () => {
        animationFrameRef.current = null;
        const point = latestPointRef.current;
        if (point) applyPointerPosition(point.x, point.y);
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== dragRef.current?.pointerId) return;
        moveEvent.preventDefault();
        latestPointRef.current = { x: moveEvent.clientX, y: moveEvent.clientY };
        if (animationFrameRef.current === null) {
          animationFrameRef.current = window.requestAnimationFrame(paintLatestPoint);
        }
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", finishResize);
        window.removeEventListener("pointercancel", finishResize);
        if (animationFrameRef.current !== null) {
          window.cancelAnimationFrame(animationFrameRef.current);
          animationFrameRef.current = null;
        }
        dragRef.current = null;
        latestPointRef.current = null;
        setIsResizing(false);
        document.body.style.userSelect = previousBodyUserSelect;
        document.body.style.cursor = previousBodyCursor;
        document.documentElement.style.cursor = previousRootCursor;
        dragCleanupRef.current = null;
      };

      const finishResize = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== dragRef.current?.pointerId) return;
        latestPointRef.current = { x: upEvent.clientX, y: upEvent.clientY };
        if (animationFrameRef.current !== null) {
          window.cancelAnimationFrame(animationFrameRef.current);
          animationFrameRef.current = null;
        }
        applyPointerPosition(upEvent.clientX, upEvent.clientY);
        cleanup();
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handlePointerMove, { passive: false });
      window.addEventListener("pointerup", finishResize);
      window.addEventListener("pointercancel", finishResize);
    },
    [allowHorizontalResize, applyPointerPosition, enabled, maxHeight, minHeight, minWidth],
  );

  const resetDimension = useCallback(
    (direction: ResizeDirection) => {
      const resetHeight = direction === "bottom" || direction === "bottom-right";
      const resetWidth = direction !== "bottom";
      setSize((current) => ({
        width: resetWidth ? undefined : current.width,
        height: resetHeight ? undefined : current.height,
      }));
      queueSave({
        ...(resetHeight ? { customHeight: undefined } : {}),
        ...(resetWidth ? { customWidth: undefined } : {}),
      });
    },
    [queueSave],
  );

  const resizeWithKeyboard = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>, direction: ResizeDirection) => {
      const step = event.shiftKey ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;

      if (event.key === "Home" || event.key === "Delete") {
        event.preventDefault();
        resetDimension(direction);
        return;
      }

      let widthDelta = 0;
      let heightDelta = 0;
      if (event.key === "ArrowDown" && (direction === "bottom" || direction === "bottom-right")) {
        heightDelta = step;
      } else if (event.key === "ArrowUp" && (direction === "bottom" || direction === "bottom-right")) {
        heightDelta = -step;
      } else if (event.key === "ArrowRight" && direction === "right") {
        widthDelta = step;
      } else if (event.key === "ArrowLeft" && direction === "right") {
        widthDelta = -step;
      } else if (event.key === "ArrowLeft" && direction === "left") {
        widthDelta = step;
      } else if (event.key === "ArrowRight" && direction === "left") {
        widthDelta = -step;
      } else if (event.key === "ArrowRight" && direction === "bottom-right") {
        widthDelta = step;
      } else if (event.key === "ArrowLeft" && direction === "bottom-right") {
        widthDelta = -step;
      } else {
        return;
      }

      event.preventDefault();
      const parentWidth = containerRef.current?.parentElement?.getBoundingClientRect().width ?? window.innerWidth;
      const next: ToolSize = {};
      if (heightDelta) {
        next.height = Math.round(
          clampToolDimension(
            rect.height + heightDelta,
            minHeight,
            Math.max(minHeight, Math.min(maxHeight, Math.floor(window.innerHeight * 0.9))),
          ),
        );
      }
      if (widthDelta && allowHorizontalResize) {
        next.width = Math.round(
          clampToolDimension(rect.width + widthDelta, Math.min(minWidth, parentWidth), parentWidth),
        );
      }
      setSize((current) => ({ ...current, ...next }));
      queueSave({
        ...(next.height !== undefined ? { customHeight: next.height } : {}),
        ...(next.width !== undefined ? { customWidth: next.width } : {}),
      });
    },
    [allowHorizontalResize, maxHeight, minHeight, minWidth, queueSave, resetDimension],
  );

  useEffect(() => {
    const handlePageHide = () => flushPendingSave();
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      dragCleanupRef.current?.();
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      flushPendingSave();
    };
  }, [flushPendingSave]);

  const style = useMemo<CSSProperties>(() => {
    if (!enabled) return { width: "100%" };
    const viewportMax = typeof window === "undefined"
      ? maxHeight
      : Math.max(minHeight, Math.min(maxHeight, Math.floor(window.innerHeight * 0.9)));
    return {
      boxSizing: "border-box",
      height: size.height,
      maxHeight: size.height !== undefined ? viewportMax : undefined,
      minHeight,
      width: allowHorizontalResize && size.width !== undefined ? size.width : undefined,
      minWidth: allowHorizontalResize ? `min(${minWidth}px, 100%)` : undefined,
      maxWidth: "100%",
    };
  }, [allowHorizontalResize, enabled, maxHeight, minHeight, minWidth, size.height, size.width]);

  return {
    allowHorizontalResize,
    containerRef,
    hasFixedHeight: enabled && size.height !== undefined,
    isResizing,
    resetDimension,
    resizeWithKeyboard,
    startResize,
    style,
  };
}

export function ResizableToolContainer({
  children,
  className = "",
  contentClassName = "",
  ariaLabel = "Resizable tool",
  ...options
}: ResizableToolContainerProps) {
  const {
    allowHorizontalResize,
    containerRef,
    hasFixedHeight,
    isResizing,
    resetDimension,
    resizeWithKeyboard,
    startResize,
    style,
  } = useResizable(options);

  const handleBase =
    "group/resize-handle absolute z-30 touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/70";
  const lineBase =
    "pointer-events-none absolute rounded-full bg-indigo-500/70 opacity-0 shadow-[0_0_10px_rgba(99,102,241,0.65)] transition-opacity duration-150 group-hover/resize-handle:opacity-100 group-focus-visible/resize-handle:opacity-100 dark:bg-white/10";
  const activeLine = isResizing ? "opacity-100" : "";

  const handleProps = (direction: ResizeDirection) => ({
    "data-resize-handle": direction,
    onDoubleClick: () => resetDimension(direction),
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => resizeWithKeyboard(event, direction),
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => startResize(event, direction),
    role: "separator",
    tabIndex: 0,
    title: `Drag to resize ${direction.replace("-", " ")}; double-click to reset`,
  });

  return (
    <div
      ref={containerRef}
      className={`relative min-w-0 ${className}`}
      style={style}
      data-resize-surface={options.surface}
      data-resizing={isResizing || undefined}
      aria-label={ariaLabel}
    >
      <div className={`${hasFixedHeight ? "h-full min-h-0 overflow-hidden" : ""} ${contentClassName}`}>
        {children}
      </div>

      {options.enabled !== false && (
        <>
          <div
            {...handleProps("bottom")}
            aria-label={`Resize ${ariaLabel} height`}
            aria-orientation="horizontal"
            className={`${handleBase} inset-x-3 bottom-0 h-2 cursor-ns-resize`}
          >
            <span className={`${lineBase} ${activeLine} bottom-0 left-1/2 h-0.5 w-14 -translate-x-1/2`} />
          </div>

          {allowHorizontalResize && (
            <>
              <div
                {...handleProps("left")}
                aria-label={`Resize ${ariaLabel} width from left edge`}
                aria-orientation="vertical"
                className={`${handleBase} bottom-3 left-0 top-3 w-2 cursor-ew-resize`}
              >
                <span className={`${lineBase} ${activeLine} bottom-1/2 left-0 h-14 w-0.5 translate-y-1/2`} />
              </div>
              <div
                {...handleProps("right")}
                aria-label={`Resize ${ariaLabel} width from right edge`}
                aria-orientation="vertical"
                className={`${handleBase} bottom-3 right-0 top-3 w-2 cursor-ew-resize`}
              >
                <span className={`${lineBase} ${activeLine} bottom-1/2 right-0 h-14 w-0.5 translate-y-1/2`} />
              </div>
              <div
                {...handleProps("bottom-right")}
                aria-label={`Resize ${ariaLabel} width and height`}
                className={`${handleBase} bottom-0 right-0 z-40 h-5 w-5 cursor-nwse-resize`}
              >
                <span
                  className={`absolute bottom-1 right-1 h-2.5 w-2.5 rounded-br border-b-2 border-r-2 border-indigo-500/40 opacity-0 transition-opacity group-hover/resize-handle:opacity-100 group-focus-visible/resize-handle:opacity-100 dark:border-indigo-300/50 ${activeLine}`}
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
