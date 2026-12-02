import { useEffect, useRef } from "react";

/*
 * One Escape key, one layer. ResizablePopup and AnchoredPopover each close on
 * a document-level Escape, so with a step pop-up open over its task (and a
 * menu over that) a single press would close everything at once. Layers that
 * register here are closed one at a time, top first, and the press stops
 * before those document listeners see it.
 *
 * Inline editors mark themselves with `data-esc-local`: their own Escape
 * (cancel the edit) runs instead, and they stop it from travelling further.
 */
const layers: Array<{ current: () => void }> = [];

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !layers.length) return;
  if ((event.target as Element | null)?.closest?.('[data-esc-local], [data-dropdown-owner], [data-dropdown-trigger][aria-expanded="true"]')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  layers[layers.length - 1].current();
}

export function useEscapeLayer(onEscape: () => void, active = true) {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return;
    layers.push(handler);
    if (layers.length === 1) window.addEventListener("keydown", onKeyDown, true);
    return () => {
      const index = layers.lastIndexOf(handler);
      if (index >= 0) layers.splice(index, 1);
      if (!layers.length) window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active]);
}
