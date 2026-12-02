export const SYNC_TOOLTIP_WIDTH = 320;

/** Centre the card on the hovered chips; flip above when there is no room below. */
export function syncTooltipPosition(
  rect: { left: number; top: number; bottom: number; width?: number },
  itemCount: number,
  viewport: { width: number; height: number },
) {
  const width = SYNC_TOOLTIP_WIDTH;
  const height = 92 + itemCount * 46;
  const below = rect.bottom + 10;
  const above = below + height > viewport.height - 8;
  const centre = rect.left + (rect.width ?? 0) / 2;
  const left = Math.max(8, Math.min(centre - width / 2, viewport.width - width - 8));
  return {
    left,
    top: above ? Math.max(8, rect.top - height - 10) : below,
    above,
    arrow: Math.max(16, Math.min(centre - left, width - 16)),
  };
}
