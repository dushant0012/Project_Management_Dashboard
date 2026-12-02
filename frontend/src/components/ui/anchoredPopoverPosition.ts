interface AnchorBounds { left: number; top: number; bottom: number; width: number }

/** Position a popup within the viewport, including after its trigger scrolls away. */
export function anchoredPopoverPosition(anchor: AnchorBounds, viewport: { width: number; height: number }, contentHeight: number, preferredWidth: number, placement: "auto" | "bottom" = "auto") {
  const margin = 8, gap = 4;
  const usableHeight = Math.max(0, viewport.height - margin * 2);
  const width = Math.min(Math.max(preferredWidth, anchor.width), Math.max(0, viewport.width - margin * 2));
  const desiredHeight = Math.min(Math.max(0, contentHeight), usableHeight);
  const below = Math.max(0, Math.min(usableHeight, viewport.height - anchor.bottom - gap - margin));
  const above = Math.max(0, Math.min(usableHeight, anchor.top - gap - margin));
  if (placement === "bottom") {
    return {
      width,
      left: Math.max(margin, Math.min(anchor.left, viewport.width - width - margin)),
      top: anchor.bottom + gap,
      maxHeight: below,
    };
  }
  // Open downward when it fits; flip above only when it fully fits there. Otherwise keep it whole
  // and slide it up against the bottom edge (like ClickUp) instead of a cramped scrolling list.
  const fitsBelow = below >= desiredHeight;
  const openAbove = !fitsBelow && above >= desiredHeight;
  const maxHeight = fitsBelow || openAbove ? desiredHeight || usableHeight : usableHeight;
  const height = Math.min(desiredHeight, maxHeight);
  const preferredTop = openAbove ? anchor.top - height - gap : fitsBelow ? anchor.bottom + gap : viewport.height - height - margin;
  return {
    width,
    left: Math.max(margin, Math.min(anchor.left, viewport.width - width - margin)),
    top: Math.max(margin, Math.min(preferredTop, viewport.height - height - margin)),
    maxHeight,
  };
}
