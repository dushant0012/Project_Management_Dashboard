/* ── Shared board layout engine ────────────────────────────────────────────
 * The placement maths behind the SOP Overview board and the W List Overview /
 * Whiteboard surfaces. One implementation, not two: the repel rule, the
 * content-driven stacking and the four presets are the same behaviour in both,
 * and a second copy would drift the first time either was fixed.
 *
 * Nothing here touches React or either page's data — it is pure geometry, which
 * is what makes it cheap to reason about and safe to share.
 */

/** A card's natural height before anything measures it. Only ever a fallback:
 *  real cards report their own height and are stacked on that. */
export const CARD_H = 340;

/* ── The size a TOOL starts at, everywhere ────────────────────────────────
 * The Designer's Option 1 canvas gives every tool it places the same starting
 * box — `CATEGORY_DIMS.tool`, 300 × 240 — whichever tool it is, because none
 * of the 21 widgets in the registry declares a size of its own; the surface
 * decides. Copied here as the ONE answer for the SOP and W List canvases too,
 * which had each invented their own (a half-lane column on SOP, a 420 × 300
 * card on W List). Three surfaces, three sizes, for the same tool dropped on
 * what is meant to be the same kind of board.
 *
 * The width is real; the height is a FLOOR, the same rule the Designer uses —
 * only a hand-drag of a card's own resize handle (`manual`) turns it into a
 * fixed, scrollable box. */
export const TOOL_CARD_W = 300;
export const TOOL_CARD_H = 240;
export const GAP = 20;
export const MIN_W = 260;
export const MIN_H = 160;

export type Box = { x: number; y: number; w: number; h: number };
export type PlacedBox = { id: string } & Box;

export type BoardLayoutMode = "studio" | "balanced" | "spotlight" | "grid";

/* One accent per preset, so four pills read as four distinct choices at a
   glance — colour identifies a layout far faster than reading its name.
   Every class is spelled out in full: a string assembled from an accent name at
   runtime is invisible to Tailwind's static scan and would ship no CSS at all.
   Active and idle are both tinted, so the row looks like four choices rather
   than three grey buttons and one live one. */
export const BOARD_LAYOUT_PRESETS: {
  mode: BoardLayoutMode; label: string; blurb: string; active: string; idle: string;
}[] = [
  {
    mode: "studio", label: "Studio", blurb: "Every section full width, stacked in order — the way the tabs themselves read.",
    active: "border-indigo-400 bg-indigo-100 text-indigo-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:border-indigo-400/60 dark:bg-indigo-500/25 dark:text-indigo-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
    idle:   "border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-400/25 dark:bg-indigo-500/10 dark:text-indigo-300/80 dark:hover:text-indigo-300",
  },
  {
    mode: "balanced", label: "Balanced", blurb: "An even two-column masonry; each card drops into the shorter column.",
    active: "border-sky-400 bg-sky-100 text-sky-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:border-sky-400/60 dark:bg-sky-500/25 dark:text-sky-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
    idle:   "border-sky-200 bg-sky-50/70 text-sky-700 hover:border-sky-300 hover:bg-sky-100 dark:border-sky-400/25 dark:bg-sky-500/10 dark:text-sky-300/80 dark:hover:text-sky-300",
  },
  {
    mode: "spotlight", label: "Spotlight", blurb: "One narrow lane on the left, everything else balanced on the right.",
    active: "border-fuchsia-400 bg-fuchsia-100 text-fuchsia-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:border-fuchsia-400/60 dark:bg-fuchsia-500/25 dark:text-fuchsia-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
    idle:   "border-fuchsia-200 bg-fuchsia-50/70 text-fuchsia-700 hover:border-fuchsia-300 hover:bg-fuchsia-100 dark:border-fuchsia-400/25 dark:bg-fuchsia-500/10 dark:text-fuchsia-300/80 dark:hover:text-fuchsia-300",
  },
  {
    mode: "grid", label: "Grid", blurb: "Every card the same size in one aligned wall — nothing towers over anything.",
    active: "border-amber-400 bg-amber-100 text-amber-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:border-amber-400/60 dark:bg-amber-500/25 dark:text-amber-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
    idle:   "border-amber-200 bg-amber-50/70 text-amber-700 hover:border-amber-300 hover:bg-amber-100 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-300/80 dark:hover:text-amber-300",
  },
];

/** How many columns a board of this width should use. Below ~900px there is not
 *  room for two readable columns, so it stays at one. */
const columnsFor = (lane: number) => (lane > 900 ? 2 : 1);

/** The width a card gets when it has never been sized by hand.
 *
 *  This exists because "no stored width" was being answered in two different
 *  places with two different numbers: `stackAuto` laid unplaced cards out in
 *  COLUMNS, but a card that already had an x/y and no width fell back to the
 *  whole lane — so any card that had ever been moved became full width and one
 *  component filled the entire sheet. Both paths now ask this one function.
 *
 *  A `wide` card (a week grid, a chart, a board) still takes the full lane: in
 *  a column it either scrolls sideways or collapses its own columns together.
 */
export function autoCardWidth(containerWidth: number, wide = false): number {
  const lane = Math.max(MIN_W, containerWidth - GAP);
  if (wide) return lane;
  const cols = columnsFor(lane);
  return Math.max(MIN_W, Math.floor((lane - GAP * (cols - 1)) / cols));
}

/** Compute a box per card. Pure: the caller commits the result through the same
 *  move/resize actions a hand-drag uses, so a preset and a manual nudge are the
 *  same kind of change and persist identically. */
export function computeBoardLayout(
  mode: BoardLayoutMode,
  uids: string[],
  containerWidth: number,
  measured: Record<string, number> = {},
  /** Components whose content is inherently wide. They keep the full lane in
   *  EVERY preset — a week grid or a chart squeezed into half a column collapses
   *  its own columns and reads as broken, which is not a layout choice the
   *  presets should be able to make. Only their vertical order changes. */
  wideIds: Set<string> = new Set(),
): Map<string, Box> {
  const out = new Map<string, Box>();
  const lane = Math.max(MIN_W, containerWidth - GAP);
  const heightOf = (id: string) => measured[id] ?? CARD_H;

  if (mode === "studio") {
    let y = 0;
    for (const id of uids) {
      const h = heightOf(id);
      out.set(id, { x: 0, y, w: lane, h });
      y += h + GAP;
    }
    return out;
  }

  if (mode === "grid") {
    /* A real aligned wall: every card the same size, so nothing towers. */
    const cols = columnsFor(lane);
    const w = Math.max(MIN_W, Math.floor((lane - GAP * (cols - 1)) / cols));
    const h = Math.max(...uids.map(heightOf), CARD_H);
    let col = 0;
    let y = 0;
    for (const id of uids) {
      if (wideIds.has(id)) {
        if (col !== 0) { y += h + GAP; col = 0; }   // finish the part-built row
        out.set(id, { x: 0, y, w: lane, h: heightOf(id) });
        y += heightOf(id) + GAP;
        continue;
      }
      out.set(id, { x: col * (w + GAP), y, w, h });
      col += 1;
      if (col >= cols) { col = 0; y += h + GAP; }
    }
    return out;
  }

  if (mode === "spotlight") {
    /* A narrow reading lane and a wider working area. The first card takes the
       lane — it is the one being spotlighted — and the rest balance beside it. */
    const laneW = Math.max(MIN_W, Math.round(lane * 0.34));
    const restX = laneW + GAP;
    const restW = Math.max(MIN_W, lane - restX);
    let laneY = 0;
    let restY = 0;
    uids.forEach((id, i) => {
      const h = heightOf(id);
      if (wideIds.has(id)) {
        const y = Math.max(laneY, restY);
        out.set(id, { x: 0, y, w: lane, h });
        laneY = restY = y + h + GAP;
      } else if (i === 0) {
        out.set(id, { x: 0, y: laneY, w: laneW, h });
        laneY += h + GAP;
      } else {
        out.set(id, { x: restX, y: restY, w: restW, h });
        restY += h + GAP;
      }
    });
    return out;
  }

  /* balanced — shortest-column masonry, so the columns stay level instead of
     one towering over a mostly empty other. */
  const cols = columnsFor(lane);
  const w = Math.max(MIN_W, Math.floor((lane - GAP * (cols - 1)) / cols));
  const heights = new Array(cols).fill(0);
  for (const id of uids) {
    const h = heightOf(id);
    if (wideIds.has(id)) {
      /* Full lane and a row of its own: it starts below every column and levels
         them all after, so nothing ends up beside it. */
      const y = Math.max(...heights);
      out.set(id, { x: 0, y, w: lane, h });
      heights.fill(y + h + GAP);
      continue;
    }
    let c = 0;
    for (let i = 1; i < cols; i++) if (heights[i] < heights[c]) c = i;
    out.set(id, { x: c * (w + GAP), y: heights[c], w, h });
    heights[c] += h + GAP;
  }
  return out;
}

/** Where cards that have never been placed should sit: stacked into the free
 *  space below whatever is already on the board, at their REAL measured
 *  heights. Two things fall out of this — a short card no longer reserves room
 *  it does not need, and a freshly added card lands in a gap instead of on top
 *  of something. */
export function stackAuto(
  ids: string[],
  placed: PlacedBox[],
  containerWidth: number,
  measured: Record<string, number>,
  /** Ids whose content is inherently wide — a week grid, a chart, a board. They
   *  take the whole lane and a row of their own; squeezed into a column they
   *  either scroll sideways or collapse their columns onto each other, and
   *  leave dead space below either way. */
  wideIds: Set<string> = new Set(),
  /** Sizes a card has ALREADY been given by hand, keyed by id.
   *
   *  Auto-flow decides where a card goes; it must not decide how big it is.
   *  Without this it did both: a card that had been resized but never dragged
   *  still had no x/y, so it came through here and was re-issued the default
   *  column width every render — its stored width was written, saved, and then
   *  ignored on the way back out. Resizing such a card looked like it had not
   *  taken, and Reset, which writes exactly that default width, looked dead.
   *  Packing uses the real width too, so a widened card still reserves the room
   *  it occupies instead of being overlapped by its neighbours. */
  sizes: Record<string, { w?: number; h?: number }> = {},
): Map<string, Box> {
  const lane = Math.max(MIN_W, containerWidth - GAP);
  const cols = columnsFor(lane);
  const w = Math.max(MIN_W, Math.floor((lane - GAP * (cols - 1)) / cols));

  const heights = new Array(cols).fill(0);
  for (const b of placed) {
    const c = Math.min(cols - 1, Math.max(0, Math.round(b.x / (w + GAP))));
    heights[c] = Math.max(heights[c], b.y + b.h + GAP);
  }

  const out = new Map<string, Box>();
  for (const id of ids) {
    const h = sizes[id]?.h ?? measured[id] ?? CARD_H;
    /* Never wider than the lane: a width stored while the board was one column
       must not reach into a second one now that there are two. */
    const cw = Math.max(MIN_W, Math.min(lane, sizes[id]?.w ?? (wideIds.has(id) ? lane : w)));
    /* A card wider than a single column gets a row to itself for the same
       reason a `wide` one does — there is no space beside it. */
    if (wideIds.has(id) || cw > w + 1) {
      /* A full-lane card starts below EVERY column and levels them all after,
         so nothing can end up beside it or under it by accident. */
      const y = Math.max(...heights);
      out.set(id, { x: 0, y, w: cw, h });
      heights.fill(y + h + GAP);
      continue;
    }
    let c = 0;
    for (let i = 1; i < cols; i++) if (heights[i] < heights[c]) c = i;
    out.set(id, { x: c * (w + GAP), y: heights[c], w: cw, h });
    heights[c] += h + GAP;
  }
  return out;
}

const intersects = (a: PlacedBox, b: PlacedBox) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Repel: same poles push apart — the Designer's Option 1 solver.
 *
 *  Cards are freely positioned, so two can be dropped on the same spot and one
 *  silently buries the other. The card named by `anchorId` keeps the place the
 *  user chose; everything it overlaps is pushed clear. Pass an empty anchor to
 *  settle a whole board, which is what each renderer does so no card can ever
 *  be left underneath another whatever the board's history.
 *
 *  ── Why this replaced the vertical-only version ──────────────────────────
 *  This used to displace along Y only, on the reasoning that a board of
 *  full-width sections has no horizontal room to escape into. That stopped
 *  being true once tools joined the same canvases: a half-lane Calendar beside
 *  a half-lane To Do has plenty of sideways room, and forcing it downward
 *  instead pushed it past content it should have sat next to, then left the
 *  board taller than it needed to be.
 *
 *  It is now the same minimum-translation-vector solver the Designer's Option 1
 *  canvas uses, so all four surfaces (SOP Overview 1 and 2, W List Overview 1
 *  and 2) behave identically to it:
 *
 *   • push along whichever axis needs the SMALLER nudge, so a card slides
 *     aside when that is nearer than dropping below — this is what reads as
 *     two cards repelling rather than one falling;
 *   • push toward the side the mover already leans, and flip to the other side
 *     when the near side would clamp at the 0 edge and still overlap;
 *   • the anchor never yields; between two merely-displaced cards the later one
 *     yields, so the result is deterministic and cannot oscillate;
 *   • and a final GUARANTEE pass: anything still overlapping after the smooth
 *     solver settles is dropped straight into the free space below whatever it
 *     still collides with. The canvas grows downward, so there is always
 *     somewhere to land — which turns "should not overlap" into "cannot".
 */
export function repelOverlaps(boxes: PlacedBox[], anchorId: string): Map<string, { x: number; y: number }> {
  /* Work on a private copy: callers pass boxes they still render from, and a
     solver that mutated them would move cards behind React's back. */
  const work = new Map<string, PlacedBox>();
  for (const b of boxes) work.set(b.id, { ...b });
  const order = boxes.map(b => b.id);
  const moved = new Map<string, { x: number; y: number }>();

  const yieldOf = (idA: string, idB: string) =>
    idA === anchorId ? idB : idB === anchorId ? idA : idB;

  /* The smooth solver. Eight passes lets a push cascade into a third card
     without two merely-displaced cards fighting forever. */
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const a = work.get(order[i])!;
        const b = work.get(order[j])!;
        if (!intersects(a, b)) continue;

        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);

        const moverId = yieldOf(a.id, b.id);
        const mover = work.get(moverId)!;
        const fixed = moverId === a.id ? b : a;

        if (overlapX < overlapY) {
          const leansLeft = mover.x + mover.w / 2 < fixed.x + fixed.w / 2;
          let nx = leansLeft ? fixed.x - mover.w - GAP : fixed.x + fixed.w + GAP;
          /* Only the left and top edges are hard — the board grows right and
             down — so a clamp at 0 is the one case that can fail to clear. */
          if (nx < 0) nx = fixed.x + fixed.w + GAP;
          mover.x = Math.max(0, nx);
        } else {
          const leansUp = mover.y + mover.h / 2 < fixed.y + fixed.h / 2;
          let ny = leansUp ? fixed.y - mover.h - GAP : fixed.y + fixed.h + GAP;
          if (ny < 0) ny = fixed.y + fixed.h + GAP;
          mover.y = Math.max(0, ny);
        }
        moved.set(moverId, { x: mover.x, y: mover.y });
        changed = true;
      }
    }
    if (!changed) break;
  }

  /* Guarantee pass. The loop above is a smooth minimum-nudge solver, not a
     proof: a genuine three-card cascade (A pushes B, B's new spot overlaps C,
     which the pass that moved B has already finished checking) can survive a
     fixed pass budget. Rather than raise the count and hope, anything still
     overlapping is deterministically dropped below what it collides with. */
  let settling = true;
  let guard = 0;
  while (settling && guard < order.length + 2) {
    settling = false;
    guard++;
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const a = work.get(order[i])!;
        const b = work.get(order[j])!;
        if (!intersects(a, b)) continue;
        const moverId = yieldOf(a.id, b.id);
        const mover = work.get(moverId)!;
        const fixed = moverId === a.id ? b : a;
        mover.y = fixed.y + fixed.h + GAP;
        moved.set(moverId, { x: mover.x, y: mover.y });
        settling = true;
      }
    }
  }

  moved.delete(anchorId);
  return moved;
}
