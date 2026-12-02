import { useCallback, useEffect, useRef, useState } from "react";
/* `GripVertical`, not `Move`: the Designer's Option 1 canvas marks a
   draggable card with the six-dot grip, and one drag affordance across every
   board is what makes "this can be picked up" readable without relearning it
   per dashboard. */
import { GripVertical, RotateCcw, Trash2 } from "lucide-react";
import type { PushedItem } from "../../designer/details/pushedFields";
import {
  BOARD_LAYOUT_PRESETS, CARD_H, GAP, MIN_H, MIN_W, TOOL_CARD_H, TOOL_CARD_W,
  autoCardWidth, computeBoardLayout, repelOverlaps, stackAuto,
  type BoardLayoutMode, type PlacedBox,
} from "../../panel/boardLayout";
import { isWidgetDrag, type AttachedPosition } from "../../panel/AttachedWidgets";
import { findScrollParent, startEdgeAutoScroll } from "../../panel/dragAutoScroll";
import { REGISTRY_BY_ID } from "../../panel/registry";
import type { PanelData, WidgetSettings } from "../../panel/types";
import { WidgetBoundary } from "../../panel/WidgetBoundary";
import { SOP_FIELD_BY_ID } from "./registry";
import type { SopFieldCtx } from "./types";

/* ── The Overview board ────────────────────────────────────────────────────
 * The same canvas contract as the Designer's Option 1 and the W List surface:
 * cards are absolutely positioned so they can be arranged freely, and a card
 * that has never been dragged has no x/y of its own and is auto-flowed into the
 * next free slot — otherwise every fresh push lands on top of the last at 0,0.
 *
 * The drag writes straight to the node's transform and commits to state only on
 * release: one paint per frame while moving, instead of a React render per
 * pointer event. That is what keeps it smooth with a dozen cards down.
 */

/* A card on this board IS a tab section, so its DEFAULT is a section's shape:
   the full width of the board, not a 420px tile. The old fixed 420×300 is
   exactly why a pushed Description read as a small floating box instead of the
   full-width section it is one tab over. */
/* The placement maths lives in `panel/boardLayout` so this surface and the
 * W List board share one implementation. What stays here is only how the
 * cards are DRAWN and dragged. */
/* ── Why cards used to have dead space under them ─────────────────────────
 * Every card was rendered at a FIXED `height: CARD_H` (340px), whatever it
 * contained. A short section — Details is the obvious one — therefore drew a
 * 340px box around ~120px of content and left the rest empty. The card was
 * never sized to its content; it was sized to a constant.
 *
 * So height is now CONTENT-DRIVEN by default, and only becomes a fixed box once
 * the user has actually dragged a resize handle (`manual`). That is exactly what
 * the `manual` flag was introduced for: an auto/preset size is a floor, never a
 * forced, scrollable box.
 */

/* Eight edges and corners. Each is only 6px thick (10px at the corners), so
   they sit above the card body without ever stealing a click from it — the same
   trade the customer popup's resize handles make. This is drawing, not
   geometry, which is why it stays with the surface. */
const RESIZE_HANDLES: { dir: string; className: string; cursor: string }[] = [
  { dir: "n",  className: "left-2 right-2 top-0 h-1.5",    cursor: "cursor-ns-resize" },
  { dir: "s",  className: "left-2 right-2 bottom-0 h-1.5", cursor: "cursor-ns-resize" },
  { dir: "w",  className: "top-2 bottom-2 left-0 w-1.5",   cursor: "cursor-ew-resize" },
  { dir: "e",  className: "top-2 bottom-2 right-0 w-1.5",  cursor: "cursor-ew-resize" },
  { dir: "nw", className: "left-0 top-0 h-2.5 w-2.5",      cursor: "cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-2.5 w-2.5",     cursor: "cursor-nesw-resize" },
  { dir: "sw", className: "left-0 bottom-0 h-2.5 w-2.5",   cursor: "cursor-nesw-resize" },
  { dir: "se", className: "right-0 bottom-0 h-2.5 w-2.5",  cursor: "cursor-nwse-resize" },
];

export { BOARD_LAYOUT_PRESETS as SOP_LAYOUT_PRESETS, computeBoardLayout as computeSopLayout };
export type SopLayoutMode = BoardLayoutMode;

export default function SopPushSurface({
  items,
  ctx,
  onRemove,
  onMove,
  onResize,
  minHeight = 460,
  /* Fill the height of the container rather than stopping at the last card.
     On the First Overview TAB the board is the whole page: if it stops short,
     the empty space below it belongs to the scroller, not to the board, and a
     tool dropped there lands on nothing at all — which is exactly how it
     behaved. */
  grow = false,
  toolData,
  toolIds = [],
  toolPositions = {},
  toolSettings = {},
  onToolSettingsChange,
  onToolDrop,
  onToolRemove,
  onToolMove,
  onToolResize,
  canEdit = true,
}: {
  items: PushedItem[];
  ctx: SopFieldCtx;
  onRemove: (uid: string) => void;
  onMove: (uid: string, x: number, y: number) => void;
  onResize: (uid: string, w: number, h: number, manual: boolean) => void;
  minHeight?: number;
  grow?: boolean;
  /* Tools dropped straight from the Tools panel onto this board. They become
     cards on the SAME canvas as the sections — same chrome, same drag, same
     resize — rather than living in a separate boxed-off strip. */
  /* The dashboard's real rows. Without this a tool renders its empty state —
     wired, but showing nothing, which looks identical to a broken tool. */
  toolData?: PanelData;
  toolIds?: string[];
  toolPositions?: Record<string, AttachedPosition>;
  /** What each tool stores (rows, notes…), by widget id, and where to save
      changes. Without these a tool forgot its contents on reload. */
  toolSettings?: Record<string, WidgetSettings>;
  onToolSettingsChange?: (widgetId: string, patch: WidgetSettings) => void;
  /* `x`/`y` are where on the board it was dropped, in board coordinates. A
     tool used to be handed over with no position at all, so wherever you
     aimed it, it was auto-flowed to the end of the stack. */
  onToolDrop?: (widgetId: string, x?: number, y?: number) => void;
  onToolRemove?: (widgetId: string) => void;
  onToolMove?: (widgetId: string, x: number, y: number) => void;
  onToolResize?: (widgetId: string, w: number, h: number, manual?: boolean) => void;
  canEdit?: boolean;
}) {
  const [dropActive, setDropActive] = useState(false);
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!canEdit) { setDropActive(false); gestureCleanupRef.current?.(); }
  }, [canEdit]);
  useEffect(() => { editAccessRef.current = canEdit; return () => { editAccessRef.current = false; gestureCleanupRef.current?.(); }; }, []);

  /* Real rendered heights, so auto-sized cards can be stacked without leaving a
     gap under a short one or letting a tall one run into its neighbour. A card
     reports its own height; the layout below reads it. */
  const [measured, setMeasured] = useState<Record<string, number>>({});
  /* The pointer handlers are created once, but they need the CURRENT boxes when
     the drag ends. A ref, refreshed each render, keeps them stable and correct. */
  const layoutRef = useRef<{ boxes: PlacedBox[] }>({ boxes: [] });
  const observers = useRef(new Map<string, ResizeObserver>());

  const measureRef = useCallback((id: string) => (node: HTMLDivElement | null) => {
    const existing = observers.current.get(id);
    if (existing) { existing.disconnect(); observers.current.delete(id); }
    if (node) nodes.current.set(id, node);
    else nodes.current.delete(id);
    if (!node || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(entries => {
      /* Ignore sub-pixel churn. The measured height feeds the layout, the
         layout sets the canvas height, and that can flip a scrollbar which
         changes the width — which changes the height again by a fraction. Left
         unguarded that is a ResizeObserver feedback loop: the page does not
         error, it just never settles. A 2px deadband breaks the cycle without
         being visible. */
      const h = Math.round(entries[0]?.contentRect.height ?? 0);
      if (!h) return;
      setMeasured(prev => (Math.abs((prev[id] ?? 0) - h) < 2 ? prev : { ...prev, [id]: h }));
    });
    ro.observe(node);
    observers.current.set(id, ro);
  }, []);

  useEffect(() => () => {
    observers.current.forEach(ro => ro.disconnect());
    observers.current.clear();
  }, []);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(1200);

  /* The board reflows when the drawer is resized, so the auto-flow has to be
     measured, not assumed. ResizeObserver rather than a window listener: the
     drawer can change width without the window doing so. */
  useEffect(() => {
    const node = hostRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(w);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  /* Same poles repel. The card the user just placed keeps its spot; anything it
     now overlaps is pushed clear of it, so nothing is ever left buried under
     something else. Runs on release, not during the drag — resolving on every
     pointer move would make the whole board twitch under the pointer. */
  const settle = useCallback((anchorId: string, box: { x: number; y: number; w: number; h: number }) => {
    if (!editAccessRef.current) return;
    const boxes = layoutRef.current.boxes.map(b =>
      b.id === anchorId ? { ...b, ...box } : { ...b },
    );
    if (!boxes.some(b => b.id === anchorId)) boxes.push({ id: anchorId, ...box });
    const moved = repelOverlaps(boxes, anchorId);
    moved.forEach((pos, id) => {
      if (id === anchorId) return;
      if (id.startsWith("tool:")) onToolMove?.(id.slice(5), pos.x, pos.y);
      else onMove(id, pos.x, pos.y);
    });
  }, [onMove, onToolMove]);

  /* Keep a node per card so the live repel can write siblings' transforms
     straight to the DOM, without a React render on every pointer move. */
  const nodes = useRef(new Map<string, HTMLElement>());

  const startDrag = useCallback((
    e: React.PointerEvent,
    uid: string,
    from: { x: number; y: number },
    commit?: (id: string, x: number, y: number) => void,
    layoutId?: string,
  ) => {
    if (!editAccessRef.current) return;
    gestureCleanupRef.current?.();
    e.preventDefault();
    const node = (e.currentTarget as HTMLElement).closest("[data-card]") as HTMLElement | null;
    if (!node) return;
    const originX = e.clientX;
    const originY = e.clientY;
    let x = from.x;
    let y = from.y;

    /* Smoothness comes from three things, not from an animation:
       1. the transform is written straight to the node, so React never renders
          during the drag — state is committed once, on release;
       2. writes are coalesced into ONE per animation frame, because a mouse can
          emit several pointermove events between two frames and painting each
          of them is wasted work;
       3. `will-change: transform` lifts the card onto its own layer up front,
          so the first movement is not the frame that pays for promotion. */
    let frame = 0;
    const anchorId = layoutId ?? uid;
    const self = layoutRef.current.boxes.find(b => b.id === anchorId);
    const selfW = self?.w ?? MIN_W;
    const selfH = self?.h ?? CARD_H;
    let pushed = new Map<string, { x: number; y: number }>();
    let cancelled = false;

    /* Carrying a card to the bottom of a board taller than the view used to
       dead-end at the edge: the pointer cannot leave the window and the page
       did not follow, so the only way down was drop, scroll, pick up again.
       The surface now scrolls itself while the pointer rests near an edge, and
       every pixel it scrolls is added to the card's board-space Y — otherwise
       the card slides out from under the cursor exactly as fast as the page
       moves. */
    let scrolled = 0;
    let lastX = originX;
    let lastY = originY;

    node.style.willChange = "transform";
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";

    const compute = () => {
      x = Math.max(0, from.x + (lastX - originX));
      y = Math.max(0, from.y + (lastY - originY) + scrolled);
    };

    const paint = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        compute();
        node.style.transform = `translate3d(${x}px, ${y}px, 0)`;

        /* Live repel. Neighbours are nudged clear WHILE the card is moving —
           waiting for the release makes the board jump once at the end instead
           of getting out of the way as you approach. Their transforms are
           written straight to the DOM for the same reason the dragged card's
           is: no React render per pointer move. State is committed once, on
           release. */
        pushed = repelOverlaps(
          layoutRef.current.boxes.map(b =>
            b.id === anchorId ? { ...b, x, y, w: selfW, h: selfH } : { ...b },
          ),
          anchorId,
        );
        pushed.forEach((pos, id) => {
          if (id === anchorId) return;
          const el = nodes.current.get(id);
          if (el) el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
        });
      });
    };

    const autoScroll = startEdgeAutoScroll(findScrollParent(node), dy => {
      scrolled += dy;
      paint();
    });

    const onMoveEvt = (ev: PointerEvent) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      autoScroll.point(ev.clientY);
      paint();
    };
    const onUp = () => {
      autoScroll.stop();
      if (frame) cancelAnimationFrame(frame);
      compute();
      node.style.willChange = "";
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMoveEvt);
      window.removeEventListener("pointerup", onUp);
      gestureCleanupRef.current = null;
      if (cancelled || !editAccessRef.current) {
        layoutRef.current.boxes.forEach(box => {
          const el = nodes.current.get(box.id);
          if (el) el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
        });
        return;
      }
      const nx = Math.round(x);
      const ny = Math.round(y);
      (commit ?? onMove)(uid, nx, ny);
      /* Commit exactly what the live repel already showed, so the board does not
         re-settle differently the instant the pointer is released. */
      pushed.forEach((pos, id) => {
        if (id === anchorId) return;
        if (id.startsWith("tool:")) onToolMove?.(id.slice(5), pos.x, pos.y);
        else onMove(id, pos.x, pos.y);
      });
    };
    window.addEventListener("pointermove", onMoveEvt);
    window.addEventListener("pointerup", onUp);
    gestureCleanupRef.current = () => { cancelled = true; onUp(); };
  }, [onMove, onToolMove]);

  /* Resize from ANY edge or corner. A direction string says which edges move:
     "n"/"w" also shift the card's origin, because dragging a top or left edge
     has to keep the OPPOSITE edge pinned — otherwise the card appears to slide
     away from the pointer instead of growing towards it. */
  const startResize = useCallback((
    e: React.PointerEvent,
    uid: string,
    dir: string,
    from: { x: number; y: number; w: number; h: number },
    commitSize?: (id: string, w: number, h: number, manual?: boolean) => void,
    commitPos?: (id: string, x: number, y: number) => void,
    layoutId?: string,
  ) => {
    if (!editAccessRef.current) return;
    gestureCleanupRef.current?.();
    e.preventDefault();
    e.stopPropagation();
    const node = (e.currentTarget as HTMLElement).closest("[data-card]") as HTMLElement | null;
    if (!node) return;
    const originX = e.clientX;
    const originY = e.clientY;
    let x = from.x;
    let y = from.y;
    let w = from.w;
    let h = from.h;
    let frame = 0;
    let cancelled = false;
    node.style.willChange = "width, height, transform";
    document.body.style.userSelect = "none";

    const onMoveEvt = (ev: PointerEvent) => {
      const dx = ev.clientX - originX;
      const dy = ev.clientY - originY;

      if (dir.includes("e")) w = Math.max(MIN_W, from.w + dx);
      if (dir.includes("s")) h = Math.max(MIN_H, from.h + dy);
      if (dir.includes("w")) {
        w = Math.max(MIN_W, from.w - dx);
        // Clamped so the card cannot be pushed off the left edge of the board.
        x = Math.max(0, from.x + (from.w - w));
      }
      if (dir.includes("n")) {
        h = Math.max(MIN_H, from.h - dy);
        y = Math.max(0, from.y + (from.h - h));
      }

      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        node.style.width = `${w}px`;
        node.style.height = `${h}px`;
        node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      });
    };
    const onUp = () => {
      if (frame) cancelAnimationFrame(frame);
      node.style.willChange = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMoveEvt);
      window.removeEventListener("pointerup", onUp);
      gestureCleanupRef.current = null;
      if (cancelled || !editAccessRef.current) {
        node.style.width = `${from.w}px`;
        node.style.height = `${from.h}px`;
        node.style.transform = `translate3d(${from.x}px, ${from.y}px, 0)`;
        return;
      }
      (commitSize ?? onResize)(uid, Math.round(w), Math.round(h), true);
      if (x !== from.x || y !== from.y) (commitPos ?? onMove)(uid, Math.round(x), Math.round(y));
      settle(layoutId ?? uid, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
    };
    window.addEventListener("pointermove", onMoveEvt);
    window.addEventListener("pointerup", onUp);
    gestureCleanupRef.current = () => { cancelled = true; onUp(); };
  }, [onResize, onMove, settle]);

/* eslint-disable-next-line */

  /* The board accepts a tool dragged straight off the Tools panel.
     `preventDefault` on dragover is what makes it a valid drop target at all;
     without it `drop` never fires. `isWidgetDrag` is used rather than a hand
     rolled `.types.includes("widgetId")` because `setData` lowercases its
     format string per spec — a case-sensitive check silently never matches. */
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!editAccessRef.current || !isWidgetDrag(e) || !onToolDrop) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = Array.from(e.dataTransfer.types)
        .some(t => t.toLowerCase() === "fromslot") ? "move" : "copy";
      if (!dropActive) setDropActive(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      // Fires when crossing onto a CHILD too; without this the highlight flickers.
      if (e.currentTarget.contains(e.relatedTarget as Node)) return;
      setDropActive(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!editAccessRef.current || !isWidgetDrag(e) || !onToolDrop) return;
      e.preventDefault();
      setDropActive(false);
      const widgetId = e.dataTransfer.getData("widgetId");
      if (!widgetId) return;
      /* Land WHERE it was dropped. The card is centred horizontally on the
         pointer and hung just below it, which is where a dragged card looks
         like it is being held — dropping at the exact pointer would put the
         card's top-left corner under the cursor and read as a jump down-right. */
      const rect = hostRef.current?.getBoundingClientRect();
      if (!rect) { onToolDrop(widgetId); return; }
      const x = Math.max(0, Math.round(e.clientX - rect.left - TOOL_CARD_W / 2));
      const y = Math.max(0, Math.round(e.clientY - rect.top - 24));
      onToolDrop(widgetId, x, y);
    },
  };

  if (!items.length && !toolIds.length) {
    /* An empty board says nothing. The instructions that used to live here were
       read once and then sat there for good, and the controls they described
       (Add Components, the Tools panel) are both on screen already — a caption
       explaining visible buttons is clutter, not help.

       It is still a live drop target; it just keeps quiet until something is
       actually dragged over it. */
    return (
      <div
        ref={hostRef}
        {...dropProps}
        className={`rounded-xl transition-colors ${grow ? "flex-1" : ""} ${
          dropActive ? "bg-dark-bg3/40 ring-2 ring-inset ring-dark-accent/50" : ""
        }`}
        style={{ minHeight }}
      />
    );
  }

  /* Cards that already have a place keep it. Everything else is stacked into the
     free space beneath them, at its real measured height — so a new card never
     lands on an existing one and never reserves room it does not use. */
  const placedBoxes: PlacedBox[] = [];
  for (const it of items) {
    if (it.x === undefined || it.y === undefined) continue;
    placedBoxes.push({ id: it.uid, x: it.x, y: it.y, w: it.w ?? autoCardWidth(width, SOP_FIELD_BY_ID[it.fieldId]?.wide), h: (it.manual ? it.h : undefined) ?? measured[it.uid] ?? CARD_H });
  }
  for (const id of toolIds) {
    const sp = toolPositions[id];
    if (!sp || sp.x === undefined || sp.y === undefined) continue;
    placedBoxes.push({ id: `tool:${id}`, x: sp.x, y: sp.y, w: sp.w ?? TOOL_CARD_W, h: (sp.manual ? sp.h : undefined) ?? measured[`tool:${id}`] ?? TOOL_CARD_H });
  }
  const unplaced = [
    ...items.filter(it => it.x === undefined || it.y === undefined).map(it => it.uid),
    /* Same test as `placedBoxes` above, not `!toolPositions[id]`: RESIZING a
       tool writes a record with a width and no x/y, so a tool that had been
       sized but never dragged passed neither test and was laid out by neither
       — it fell through to (0, 0) on top of whatever was there. */
    ...toolIds
      .filter(id => {
        const sp = toolPositions[id];
        return !sp || sp.x === undefined || sp.y === undefined;
      })
      .map(id => `tool:${id}`),
  ];
  /* Which of the unplaced cards are wide. Tools are never assumed wide: a
     widget decides its own layout and most are compact. */
  const wideIds = new Set(
    items.filter(it => SOP_FIELD_BY_ID[it.fieldId]?.wide).map(it => it.uid),
  );
  /* A card keeps a size it was given by hand even while it is still
     auto-FLOWED. Auto-flow owns where a card goes, never how big it is: without
     this, a card resized but never dragged was handed the default column width
     again on every render, so its own width was saved and then thrown away on
     the way back — which is why resizing such a card looked like it had not
     taken and Reset (which writes exactly that default) looked dead. */
  const autoSizes: Record<string, { w?: number; h?: number }> = {};
  for (const it of items) {
    if (it.x !== undefined && it.y !== undefined) continue;
    if (it.w !== undefined || it.manual) autoSizes[it.uid] = { w: it.w, h: it.manual ? it.h : undefined };
  }
  for (const id of toolIds) {
    const sp = toolPositions[id];
    if (sp && sp.x !== undefined && sp.y !== undefined) continue;
    /* Every unplaced tool declares the shared tool box, so the auto-flow packs
       around the size the card will actually be drawn at — the Designer's
       300-wide tool, not this board's column width. */
    autoSizes[`tool:${id}`] = { w: sp?.w ?? TOOL_CARD_W, h: sp?.manual ? sp.h : undefined };
  }
  const autoBoxes = stackAuto(unplaced, placedBoxes, width, measured, wideIds, autoSizes);

  /* ── Why cards were sitting on top of each other ─────────────────────────
     Stored geometry was being trusted verbatim. A card placed while the board
     was one full-width column kept `w ≈ 1200`; a card added afterwards got the
     new half-width column. A wide box and a narrow one in the second column
     then occupied the same pixels, and the wide one painted over its
     neighbour. Overlap was only ever resolved during a drag, so a board that
     was never dragged stayed broken.

     Two rules fix it for good:
       1. a stored width is CLAMPED to the lane the board currently uses, so
          stale geometry cannot reach into the next column;
       2. overlaps are resolved on every render, not only while dragging, so
          no card can ever be left underneath another whatever the history of
          the board.
     Resolution is display-only: the user's own coordinates are left in state
     untouched, and only the drawn position is corrected. */
  const lane = Math.max(MIN_W, width - GAP);
  const rawBoxes: PlacedBox[] = [
    ...placedBoxes,
    ...[...autoBoxes.entries()].map(([id, b]) => ({ id, ...b })),
  ].map(b => ({ ...b, w: Math.min(b.w, lane), x: Math.max(0, Math.min(b.x, lane - Math.min(b.w, lane))) }));

  const resolved = repelOverlaps(rawBoxes.map(b => ({ ...b })), "");
  const finalBoxes = rawBoxes.map(b => {
    const fix = resolved.get(b.id);
    return fix ? { ...b, x: fix.x, y: fix.y } : b;
  });
  const displayBox = new Map(finalBoxes.map(b => [b.id, b]));
  layoutRef.current.boxes = finalBoxes;

  const boxFor = (
    id: string,
    stored: { x?: number; y?: number; w?: number; h?: number; manual?: boolean } | undefined,
    /* Only a `wide` COMPONENT keeps the full lane; everything else, tools
       included, defaults to a column. */
    wide = false,
  ) => {
    const auto = autoBoxes.get(id);
    return {
      x: stored?.x ?? auto?.x ?? 0,
      y: stored?.y ?? auto?.y ?? 0,
      /* Same answer as the layout above — this used to say "the whole lane",
         which is what made every card that had ever been moved full width. */
      w: stored?.w ?? auto?.w ?? autoCardWidth(width, wide),
      /* A height is honoured ONLY when the user set it by hand. Presets and the
         old auto-placement both wrote a height with `manual: false`, and boards
         saved before this change still carry those — reading them back would
         keep every card pinned at 340px and the dead space with it. `manual` is
         the flag that was always meant to make this distinction. */
      h: stored?.manual ? stored?.h : undefined,
    };
  };

  const contentHeight = [...placedBoxes, ...autoBoxes.entries()].reduce((max, b: any) => {
    const box = Array.isArray(b) ? b[1] : b;
    const h = box.h ?? CARD_H;
    return Math.max(max, box.y + h);
  }, 0);

  return (
    <div
      ref={hostRef}
      {...dropProps}
      className={`relative w-full rounded-xl transition-colors ${grow ? "flex-1" : ""} ${
        dropActive ? "bg-indigo-50/60 ring-2 ring-inset ring-indigo-300 dark:bg-dark-accent/5 dark:ring-dark-accent/50" : ""
      }`}
      style={{ minHeight: Math.max(minHeight, contentHeight + GAP) }}
    >
      {items.map((it, i) => {
        const def = SOP_FIELD_BY_ID[it.fieldId];
        if (!def) return null;   // a component removed from the registry — skip, never crash
        const raw = boxFor(it.uid, it, def.wide);
        const shown = displayBox.get(it.uid);
        const pos = { x: shown?.x ?? raw.x, y: shown?.y ?? raw.y };
        const w = shown?.w ?? raw.w;
        const h = raw.h;                     // undefined until hand-resized

        return (
          <div
            key={it.uid}
            data-card
            ref={measureRef(it.uid)}
            className="group/card absolute left-0 top-0"
            /* No `height` unless the user set one: the card takes the height of
               the section inside it, which is what removes the dead space. */
            style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`, width: w, ...(h ? { height: h } : {}) }}
          >
            <div className="relative h-full min-w-0 overflow-hidden">
              {/* The card's own header strip is the drag surface, exactly as the
                  Missing Item popup does it: `cursor-move` paints the native
                  four-way arrow and the `title` shows "Drag to move" under it,
                  so the affordance costs no extra chrome. Interactive
                  descendants are excluded, so a button or field in a section
                  header still works normally.
                  It sits UNDER the control cluster (`z-0` vs `z-10`) and stops
                  short of it, so it can never swallow the remove button. */}
              <div
                onPointerDown={e => {
                  if ((e.target as HTMLElement).closest("button, a, input, select, textarea, label")) return;
                  startDrag(e, it.uid, pos);
                }}
                title={canEdit ? "Drag to move" : undefined}
                className={canEdit ? "absolute left-0 right-24 top-0 z-0 h-12 cursor-move select-none rounded-tl-xl" : "hidden"}
                aria-hidden
              />
              {/* Controls stay hidden until the card is hovered — a board of a
                  dozen cards each wearing two permanent buttons is noise. */}
              {/* The controls answer to their OWN hover zone, not the card's.
                  Hovering anywhere on a card used to light them up, so on a
                  full board every card you passed over flashed two buttons.
                  Now they appear only once the cursor is actually up in this
                  corner — the padded box is the target, which keeps them easy
                  to reach without making them a permanent fixture. */}
              {/* Grip LEFT, bin RIGHT — the side the Designer's Option 1 card
                  puts each on. These cards draw no header of their own, so the
                  pair becomes two corner clusters rather than moving into a
                  header that does not exist. Each keeps its own hover zone, so
                  passing over a card still does not flash controls on every
                  neighbour. */}
              <div className={canEdit ? "group/ctl absolute left-0 top-0 z-10 flex items-center gap-1 pb-4 pl-2 pr-6 pt-2" : "hidden"}>
                <button
                  type="button"
                  onPointerDown={e => startDrag(e, it.uid, pos)}
                  title="Drag to move"
                  aria-label={`Drag to move ${def.label}`}
                  className="cursor-grab rounded-md border border-dark-border bg-dark-bg2/90 p-1 opacity-0 transition-opacity duration-150 active:cursor-grabbing group-hover/ctl:opacity-100 group-focus-within/ctl:opacity-100 text-slate-500 shadow-sm hover:border-indigo-300 hover:text-indigo-600 dark:text-dark-text3 dark:hover:border-dark-accent/50 dark:hover:text-dark-accent"
                >
                  <GripVertical size={12} />
                </button>
              </div>
              <div className={canEdit ? "group/ctl absolute right-0 top-0 z-10 flex items-center gap-1 pb-4 pl-6 pr-2 pt-2" : "hidden"}>
                {/* Reset size — ONLY on a card somebody has actually resized.
                    `manual` is the one flag that means "this box was a
                    deliberate choice", so it is exactly the right gate: an
                    always-present reset on an untouched card is a button that
                    does nothing, and you have to press it to find that out.
                    Passing `manual: false` is what puts the card back to a
                    content-driven height — the size a fresh push gives it —
                    rather than swapping one fixed box for another. */}
                {it.manual === true && (
                  <button
                    type="button"
                    /* The DEFAULT width, not `raw.w` — that was the card's
                       CURRENT width, so resetting a widened card handed it
                       straight back and nothing moved. `autoCardWidth` is the
                       same width a fresh push gives it. */
                    onClick={() => { if (editAccessRef.current) onResize(it.uid, autoCardWidth(width, def.wide), measured[it.uid] ?? CARD_H, false); }}
                    title={`Reset ${def.label} to its default size`}
                    aria-label={`Reset ${def.label} to its default size`}
                    className="cursor-pointer rounded-md border border-dark-border bg-dark-bg2/90 p-1 text-slate-500 opacity-0 shadow-sm transition-opacity duration-150 group-hover/ctl:opacity-100 group-focus-within/ctl:opacity-100 hover:border-indigo-300 hover:text-indigo-600 dark:text-dark-text3 dark:hover:border-dark-accent/50 dark:hover:text-dark-accent"
                  >
                    <RotateCcw size={12} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { if (editAccessRef.current) onRemove(it.uid); }}
                  title={`Remove ${def.label}`}
                  aria-label={`Remove ${def.label}`}
                  className="cursor-pointer rounded-md border border-dark-border bg-dark-bg2/90 p-1 text-slate-500 opacity-0 shadow-sm transition-opacity duration-150 group-hover/ctl:opacity-100 group-focus-within/ctl:opacity-100 hover:border-rose-300 hover:text-rose-600 dark:text-dark-text3 dark:hover:text-rose-400"
                >
                  <Trash2 size={12} />
                </button>
              </div>

              <def.Body ctx={ctx} />

              {/* Resize grip, bottom-right. */}
              {canEdit && RESIZE_HANDLES.map(hd => (
                <div
                  key={hd.dir}
                  onPointerDown={e => startResize(e, it.uid, hd.dir, { x: pos.x, y: pos.y, w, h: h ?? measured[it.uid] ?? CARD_H })}
                  title={`Resize ${def.label}`}
                  className={`absolute z-20 ${hd.className} ${hd.cursor}`}
                  aria-hidden
                />
              ))}
              {/* A visible grip in the corner, so "this can be resized" is
                  discoverable without hunting for an invisible edge. */}
              {/* The grip must be INSIDE its hover zone: `group-hover` only
                  reaches descendants, so as a sibling it would never light up. */}
              <span className={canEdit ? "group/rz absolute bottom-0 right-0 z-10 h-8 w-8" : "hidden"} aria-hidden>
                <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 rounded-sm border-b-2 border-r-2 border-slate-400 opacity-0 transition-opacity duration-150 group-hover/rz:opacity-100 dark:border-dark-text3" />
              </span>
            </div>
          </div>
        );
      })}

      {/* Tools dropped from the panel, on the SAME canvas as the sections and
          with the same chrome — a tool that lands in its own separate strip is
          a tool you cannot arrange. Stacked below the sections by default. */}
      {toolIds.map((widgetId, i) => {
        const def = REGISTRY_BY_ID[widgetId];
        if (!def) return null;
        const saved = toolPositions[widgetId];
        /* A tool's own default box, not a component's: `boxFor`'s fallback is
           the component column width, which is what made a dropped tool three
           times wider here than the same tool on the Designer's canvas. */
        const raw = boxFor(`tool:${widgetId}`, { ...saved, w: saved?.w ?? TOOL_CARD_W });
        const shown = displayBox.get(`tool:${widgetId}`);
        const pos = { x: shown?.x ?? raw.x, y: shown?.y ?? raw.y };
        const w = shown?.w ?? raw.w;
        const h = raw.h;                     // undefined until hand-resized
        const Body = def.Body;

        return (
          <div
            key={`tool-${widgetId}`}
            data-card
            ref={measureRef(`tool:${widgetId}`)}
            className="group/card absolute left-0 top-0"
            style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`, width: w, ...(h ? { height: h } : {}) }}
          >
            <div className="relative h-full min-w-0 overflow-hidden">
              {/* The card's own header strip is the drag surface, exactly as the
                  Missing Item popup does it: `cursor-move` paints the native
                  four-way arrow and the `title` shows "Drag to move" under it,
                  so the affordance costs no extra chrome. Interactive
                  descendants are excluded, so a button or field in a section
                  header still works normally.
                  It sits UNDER the control cluster (`z-0` vs `z-10`) and stops
                  short of it, so it can never swallow the remove button. */}
              <div
                onPointerDown={e => {
                  if ((e.target as HTMLElement).closest("button, a, input, select, textarea, label")) return;
                  startDrag(e, widgetId, pos, onToolMove, `tool:${widgetId}`);
                }}
                title={canEdit ? "Drag to move" : undefined}
                className={canEdit ? "absolute left-0 right-24 top-0 z-0 h-12 cursor-move select-none rounded-tl-xl" : "hidden"}
                aria-hidden
              />
              {/* The controls answer to their OWN hover zone, not the card's.
                  Hovering anywhere on a card used to light them up, so on a
                  full board every card you passed over flashed two buttons.
                  Now they appear only once the cursor is actually up in this
                  corner — the padded box is the target, which keeps them easy
                  to reach without making them a permanent fixture. */}
              <div className={canEdit ? "group/ctl absolute right-0 top-0 z-10 flex items-center gap-1 pb-4 pl-6 pr-2 pt-2" : "hidden"}>
                {/* No grip here. This card HAS a header, and the header's own
                    grip — on the left, as the Designer draws it — is the drag
                    affordance. A second one floating in the corner offered the
                    same action twice and put the icon on both sides at once. */}
                {/* Reset size — only once this tool has actually been resized.
                    Same `manual` gate and same `manual: false` restore as the
                    component cards beside it. */}
                {toolPositions[widgetId]?.manual === true && onToolResize && (
                  <button
                    type="button"
                    /* The default a freshly dropped tool gets — see above. */
                    onClick={() => { if (editAccessRef.current) onToolResize(widgetId, TOOL_CARD_W, measured[`tool:${widgetId}`] ?? TOOL_CARD_H, false); }}
                    title={`Reset ${def.label} to its default size`}
                    aria-label={`Reset ${def.label} to its default size`}
                    className="cursor-pointer rounded-md border border-dark-border bg-dark-bg2/90 p-1 text-slate-500 opacity-0 shadow-sm transition-opacity duration-150 group-hover/ctl:opacity-100 group-focus-within/ctl:opacity-100 hover:border-indigo-300 hover:text-indigo-600 dark:text-dark-text3 dark:hover:border-dark-accent/50 dark:hover:text-dark-accent"
                  >
                    <RotateCcw size={12} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { if (editAccessRef.current) onToolRemove?.(widgetId); }}
                  title={`Take ${def.label} off the board`}
                  aria-label={`Take ${def.label} off the board`}
                  className="cursor-pointer rounded-md border border-dark-border bg-dark-bg2/90 p-1 text-slate-500 opacity-0 shadow-sm backdrop-blur transition-opacity duration-150 group-hover/ctl:opacity-100 group-focus-within/ctl:opacity-100 hover:border-rose-300 hover:text-rose-600 dark:text-dark-text3 dark:hover:text-rose-400"
                >
                  <Trash2 size={12} />
                </button>
              </div>

              {/* Same section shell as a pushed component, so a tool and a
                  section are the same kind of object on this board. */}
              <div className="flex h-full flex-col overflow-hidden rounded-xl border border-dark-border bg-dark-bg2 p-5 shadow-sm dark:border-dark-border dark:bg-dark-bg dark:shadow-xl">
                {/* The Designer's card header: grip on the LEFT, then the
                    tool's own icon, then its name — and the row itself is the
                    drag handle. One affordance, in the one place a reader
                    already looks to find out what a card is. */}
                <div
                  onPointerDown={e => {
                    if ((e.target as HTMLElement).closest("button, a, input, select, textarea, label")) return;
                    startDrag(e, widgetId, pos, onToolMove, `tool:${widgetId}`);
                  }}
                  title="Drag to move"
                  className="mb-2 flex shrink-0 cursor-grab items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-600 active:cursor-grabbing dark:text-indigo-300"
                >
                  <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <def.Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  <span className="truncate">{def.label}</span>
                </div>
                <div className="min-h-0 flex-1 overflow-auto">
                  <WidgetBoundary key={String(canEdit)} label={def.label} onReset={() => { if (editAccessRef.current) onToolRemove?.(widgetId); }}>
                    <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0 m-0">
                    <Body
                      data={toolData ?? { items: [], stages: [], connectionKey: "" }}
                      settings={{ ...def.defaults, ...(toolSettings[widgetId] || {}) }}
                      onSettingsChange={patch => { if (editAccessRef.current) onToolSettingsChange?.(widgetId, patch); }}
                    />
                    </fieldset>
                  </WidgetBoundary>
                </div>
              </div>

              {canEdit && RESIZE_HANDLES.map(hd => (
                <div
                  key={hd.dir}
                  onPointerDown={e => startResize(e, widgetId, hd.dir, { x: pos.x, y: pos.y, w, h: h ?? measured[`tool:${widgetId}`] ?? CARD_H }, onToolResize, onToolMove, `tool:${widgetId}`)}
                  title={`Resize ${def.label}`}
                  className={`absolute z-20 ${hd.className} ${hd.cursor}`}
                  aria-hidden
                />
              ))}
              {/* The grip must be INSIDE its hover zone: `group-hover` only
                  reaches descendants, so as a sibling it would never light up. */}
              <span className={canEdit ? "group/rz absolute bottom-0 right-0 z-10 h-8 w-8" : "hidden"} aria-hidden>
                <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 rounded-sm border-b-2 border-r-2 border-slate-400 opacity-0 transition-opacity duration-150 group-hover/rz:opacity-100 dark:border-dark-text3" />
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
