import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/* ── A resizable dialog box ────────────────────────────────────
 * Eight handles and a reset, for the customer popup.
 *
 * Written here rather than reusing `ui/ResizablePopup` on purpose: that
 * component owns its own backdrop, its own close and its own dialog events,
 * and this popup already has all three — plus a backdrop pinned between the
 * sidebar and the Tools panel, which ResizablePopup does not do. Taking it
 * would have meant either rewriting 900 lines of popup body around a different
 * shell, or editing a component three other pages depend on. This is the
 * smaller, safer half: the sizing behaviour, and nothing else.
 *
 * The drag writes straight to the node and commits to state only on release —
 * one paint per frame while dragging instead of a React render per pointer
 * event, which is what keeps a large dialog smooth under the pointer.
 *
 * The size is remembered per user, so somebody who works in a tall window
 * does not resize the same popup every morning.
 */

export type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const RESIZE_HANDLES: { dir: Dir; className: string }[] = [
  { dir: "n",  className: "left-4 right-4 top-0 h-1.5 cursor-ns-resize" },
  { dir: "s",  className: "bottom-0 left-4 right-4 h-1.5 cursor-ns-resize" },
  { dir: "w",  className: "bottom-4 left-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "e",  className: "bottom-4 right-0 top-4 w-1.5 cursor-ew-resize" },
  { dir: "nw", className: "left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "sw", className: "bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize" },
  { dir: "se", className: "bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize" },
];

const MIN_W = 640;
const MIN_H = 420;
/* Each popup remembers its OWN box. The default keeps the W List popup on the
   key it has always used, so nobody's saved size is lost; a second popup passes
   its own key rather than inheriting a size chosen for a different dialog. */
/* Versioned. A size saved before the default grew keeps overriding it forever
   — which is exactly how one customer's popup ended up noticeably smaller than
   another's on the same screen. Bumping the suffix retires those saves once;
   anything the user sizes from here on still persists. */
const DEFAULT_STORE_KEY = "tdo.wlist.dialogSize.v2";

/* ── Retire the pre-v2 saves, once, at load ────────────────────────
   MEASURED, by comparing the two screenshots side by side: on the live site
   the customer popup rendered 1750 x 780; on localhost, same build, same
   1920px screen, it rendered 1145 x 785. The HEIGHTS matched almost exactly
   and only the width was short — which rules out the formula (that would move
   both) and points squarely at a width persisted from an old drag. Bumping the
   key is not enough on its own, because a stale bundle can write the small box
   under the NEW key before the fix ever reaches the browser. So the old keys
   are deleted outright, and the floor below refuses a narrow width whatever is
   in storage. */
try {
  ["tdo.wlist.dialogSize", "tdo.wlist.draftDialogSize"].forEach(key => localStorage.removeItem(key));
} catch { /* private mode; nothing to retire */ }

export type Size = { w: number; h: number };

/** The default box: a dialog, not a second full screen. Capped so it keeps the
 *  same proportions on a laptop and on a tall monitor. */
function defaultSize(wide: boolean): Size {
  if (typeof window === "undefined") return { w: 1440, h: 900 };
  /* Sized against the space BETWEEN the rails, not the whole window: the
     dialog is pinned between the department sidebar and the Tools panel, so
     measuring against `innerWidth` left a margin on one side and none on the
     other. `--tdo-sidebar-w` and `--tdo-right-panel-w` are published live by
     Layout and PanelHost. */
  const read = (name: string, fallback: number) => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const available = Math.max(
    MIN_W,
    window.innerWidth - read("--tdo-sidebar-w", 60) - read("--tdo-right-panel-w", 0),
  );
  /* These two numbers are the LIVE site's box, measured off the screenshot the
     director signed off on: 1750 x 780 in a 1920px window with both rails
     collapsed. `available * 0.97` reproduces the width (1812 * 0.97 = 1758) and
     `innerHeight * 0.86` the height. They are not taste — they are the size
     that was approved, and localhost now renders the same one. */
  return {
    w: Math.round(Math.min(wide ? 1760 : 1280, available * 0.97)),
    h: Math.round(Math.min(880, window.innerHeight * 0.86)),
  };
}

function readStored(storeKey: string): Size | null {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey) || "null");
    if (raw && typeof raw.w === "number" && typeof raw.h === "number") return raw;
  } catch { /* private mode, or nothing saved yet */ }
  return null;
}

/** Every dialog that uses this hook, so a "reset every popup" is one call. */
export function resetAllDialogSizes(): void {
  try {
    Object.keys(localStorage)
      .filter(key => key.startsWith("tdo.") && key.includes("dialogSize"))
      .forEach(key => localStorage.removeItem(key));
  } catch { /* private mode */ }
}

/** The box to draw: the user's chosen size (or the default) fitted to the
 *  space available NOW. Pure, so it is recomputed from the same inputs every
 *  time and can never accumulate a clamp — which is what the stateful version
 *  did, leaving a dialog small after the window grew back.
 *
 *  A chosen box is honoured, but never below a floor measured against TODAY's
 *  default: a stray drag once kept every customer popup at two-thirds of the
 *  screen, and a floor taken at mount would stay small when the window grows. */
export function fitDialogSize(chosen: Size | null, base: Size, viewport: Size): Size {
  const wanted = chosen
    ? { w: Math.max(chosen.w, Math.round(base.w * 0.94)), h: Math.max(chosen.h, Math.round(base.h * 0.7)) }
    : base;
  const roomW = viewport.w - 24;
  const roomH = viewport.h - 24;
  return {
    w: Math.max(Math.min(MIN_W, roomW), Math.min(wanted.w, roomW)),
    h: Math.max(Math.min(MIN_H, roomH), Math.min(wanted.h, roomH)),
  };
}

export function useResizableDialog(wide: boolean, storeKey: string = DEFAULT_STORE_KEY) {
  const ref = useRef<HTMLDivElement | null>(null);

  /* ── Two sizes, never one ─────────────────────────────────────────────────
   * `chosen` is the box the USER asked for by dragging, or null for "our
   * default". The box on SCREEN is `chosen` (or the default) fitted to the
   * space available right now, and is recomputed, never stored.
   *
   * THE BUG THIS REPLACES
   * There used to be a single `size`. A window-resize listener clamped it with
   * `Math.min(size, innerWidth - 24)` and wrote the result back into it. So
   * shrinking Chrome shrank the dialog — correctly — and maximising Chrome
   * again left it small, because a `Math.min` can only ever take width away.
   * Worse, once somebody had dragged the dialog even once, that clamped value
   * was PERSISTED, so the small box came back on every reload. The same
   * shrink happened when the sidebar opened, and never undid itself when it
   * closed. Keeping the user's intent separate from the fitted result makes
   * the dialog follow the window in both directions, by construction.
   */
  const [chosen, setChosen] = useState<Size | null>(() => readStored(storeKey));
  const [resizing, setResizing] = useState(false);

  /* Bumped whenever the space the dialog lives in changes: the window, or
     either rail (Layout and PanelHost publish their widths as CSS variables
     on <html>, and collapsing the sidebar fires no resize event). One frame
     at most, so a window drag does not re-render per pixel. */
  const [layoutTick, setLayoutTick] = useState(0);
  useEffect(() => {
    let frame = 0;
    const bump = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; setLayoutTick(tick => tick + 1); });
    };
    window.addEventListener("resize", bump);
    const railObserver = new MutationObserver(bump);
    railObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => {
      window.removeEventListener("resize", bump);
      railObserver.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const size = useMemo<Size>(
    () => fitDialogSize(chosen, defaultSize(wide), { w: window.innerWidth, h: window.innerHeight }),
    // layoutTick is the dependency that re-reads the window and the rails.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chosen, wide, layoutTick],
  );

  /* Has the USER chosen this box? It decides whether Reset is worth showing:
     a reset on a size nobody changed is a button that does nothing. */
  const customized = chosen !== null;

  /* Only a choice is persisted — never a default, and never the fitted size,
     which is what used to turn a small window into a permanently small
     dialog. */
  useEffect(() => {
    try {
      if (chosen) localStorage.setItem(storeKey, JSON.stringify(chosen));
      else localStorage.removeItem(storeKey);
    } catch { /* private mode; not fatal */ }
  }, [chosen, storeKey]);

  const start = useCallback((event: React.PointerEvent, dir: Dir) => {
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current;
    if (!box) return;

    try { (event.currentTarget as any).setPointerCapture?.(event.pointerId); } catch { /* not fatal */ }

    const startX = event.clientX;
    const startY = event.clientY;
    const startW = box.offsetWidth;
    const startH = box.offsetHeight;

    /* The box is centred, so dragging a west or north edge has to move both
       sides at once to keep the centre still — hence the doubled delta. */
    const dx = dir.includes("w") ? -2 : dir.includes("e") ? 2 : 0;
    const dy = dir.includes("n") ? -2 : dir.includes("s") ? 2 : 0;

    let next = { w: startW, h: startH };
    let frame = 0;
    const paint = () => {
      frame = 0;
      box.style.width = `${next.w}px`;
      box.style.height = `${next.h}px`;
    };
    const onMove = (e: PointerEvent) => {
      next = {
        w: Math.max(MIN_W, Math.min(window.innerWidth - 24, startW + (e.clientX - startX) * dx)),
        h: Math.max(MIN_H, Math.min(window.innerHeight - 24, startH + (e.clientY - startY) * dy)),
      };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setResizing(false);
      setChosen(next);
    };
    setResizing(true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);

  /* Back to the default, which then follows the window and the rails again. */
  const reset = useCallback(() => {
    setChosen(null);
  }, []);

  return { ref, size, resizing, start, reset, customized };
}
