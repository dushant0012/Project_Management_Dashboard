type Size = { width: number; height: number };
type Item = { id: string; defaultSize?: Size };

/** Automatic field layouts use content sizes, never widths stretched by an older preset. */
export function fitInfoCards(items: Item[], canvasWidth: number, stacked = false, padding = 16, gap = 14) {
  const available = Math.max(1, canvasWidth - padding * 2);
  const sizes: Record<string, Size> = {};
  for (const item of items) {
    const size = item.defaultSize || { width: 184, height: 80 };
    sizes[item.id] = { width: Math.min(available, Math.max(64, size.width)), height: Math.max(48, size.height) };
  }
  if (!stacked) return { sizes, positions: packInfoCards(items, sizes, canvasWidth, padding, gap) };
  const positions: Record<string, { x: number; y: number }> = {};
  let y = padding;
  for (const item of items) {
    positions[item.id] = { x: padding, y };
    y += sizes[item.id].height + gap;
  }
  return { sizes, positions };
}

/** Fill the space beside tall cards before starting a full new row. */
export function packInfoCards(items: Item[], sizes: Record<string, Size>, canvasWidth: number, padding = 16, gap = 14) {
  const available = Math.max(1, canvasWidth - padding * 2);
  const placed: Array<{ x: number; y: number; width: number; height: number }> = [];
  const positions: Record<string, { x: number; y: number }> = {};
  for (const item of items) {
    const size = sizes[item.id] || item.defaultSize || { width: 184, height: 80 };
    const width = Math.min(available, Math.max(64, size.width));
    const height = Math.max(48, size.height);
    const levels = [...new Set([padding, ...placed.map(rect => rect.y + rect.height + gap)])].sort((a, b) => a - b);
    for (const y of levels) {
      let x = padding;
      while (x + width <= padding + available) {
        const collision = placed.find(rect => x < rect.x + rect.width + gap && x + width + gap > rect.x && y < rect.y + rect.height + gap && y + height + gap > rect.y);
        if (!collision) {
          positions[item.id] = { x, y };
          placed.push({ x, y, width, height });
          break;
        }
        x = collision.x + collision.width + gap;
      }
      if (positions[item.id]) break;
    }
  }
  return positions;
}
