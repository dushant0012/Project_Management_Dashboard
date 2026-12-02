import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useCanRemoveOwnItems } from "../../hooks/useCanRemoveOwnItems";
/* `GripVertical`, not `Move`: the Designer's Option 1 canvas marks a
   draggable card with the six-dot grip, and one drag affordance across every
   board is what makes "this can be picked up" readable without relearning it
   per dashboard. */
import { GripVertical, RotateCcw, Trash2 } from "lucide-react";
import type { PushedItem, Surface } from "../designer/details/pushedFields";
import { isWidgetDrag } from "../panel/AttachedWidgets";
import { REGISTRY_BY_ID } from "../panel/registry";
import type { AttachedPosition } from "../panel/AttachedWidgets";
import { findScrollParent, startEdgeAutoScroll } from "../panel/dragAutoScroll";
import type { PanelData, WidgetSettings } from "../panel/types";
import { WidgetBoundary } from "../panel/WidgetBoundary";
import {
  repelOverlaps, stackAuto, TOOL_CARD_H, TOOL_CARD_W, type PlacedBox,
} from "../panel/boardLayout";
import { WLIST_FIELD_BY_ID } from "./registry";
import type { WListFieldCtx } from "./types";

/* ── The push surface ──────────────────────────────────────────
 * One canvas, used by both Overview surfaces — the Whiteboard tab renders it
 * as `overview1`, the popup's Overview tab as `overview2`. Deliberately the
 * same component with the same defaults, because a card that is 420×280 on the
 * Whiteboard and something else inside the popup is two layouts to maintain
 * and two things for the user to learn.
 *
 * Cards are absolutely positioned so they can be arranged freely. A card that
 * has never been dragged has no `x`/`y` of its own and is auto-flowed into the
 * next free slot, rather than every fresh push landing on top of the last at
 * (0,0).
 *
 * The drag writes straight to the node's transform and commits to state only
 * on release: one paint per frame while moving instead of a React render per
 * pointer event, which is what keeps it smooth with a dozen cards down.
 */

const CARD_W = 420;
const CARD_H = 300;
const GAP = 16;
const MIN_W = 260;
const MIN_H = 160;

/** Where a card that has never been moved should sit. Fills left-to-right and
 *  wraps, so pushes read in the order they were made. */
function autoPosition(index: number, containerWidth: number) {
  const perRow = Math.max(1, Math.floor((containerWidth + GAP) / (CARD_W + GAP)));
  return {
    x: (index % perRow) * (CARD_W + GAP),
    y: Math.floor(index / perRow) * (CARD_H + GAP),
  };
}

/* 6px edges, 10px corners: above the card body but far too thin to steal a
   click from it. */
const RESIZE_EDGES: { dir: string; className: string; cursor: string }[] = [
  { dir: "n",  className: "left-2 right-2 top-0 h-1.5",    cursor: "cursor-ns-resize" },
  { dir: "s",  className: "left-2 right-2 bottom-0 h-1.5", cursor: "cursor-ns-resize" },
  { dir: "w",  className: "top-2 bottom-2 left-0 w-1.5",   cursor: "cursor-ew-resize" },
  { dir: "e",  className: "top-2 bottom-2 right-0 w-1.5",  cursor: "cursor-ew-resize" },
  { dir: "nw", className: "left-0 top-0 h-2.5 w-2.5",      cursor: "cursor-nwse-resize" },
  { dir: "ne", className: "right-0 top-0 h-2.5 w-2.5",     cursor: "cursor-nesw-resize" },
  { dir: "sw", className: "left-0 bottom-0 h-2.5 w-2.5",   cursor: "cursor-nesw-resize" },
  { dir: "se", className: "right-0 bottom-0 h-2.5 w-2.5",  cursor: "cursor-nwse-resize" },
];

export default function WListPushSurface({
  surface, items: savedItems, ctx, onRemove, onMove, onResize, emptyLabel, minHeight = 480, detailsFooter,
  attachedIds = [], attachedData, attachedSettings = {}, attachedPositions = {},
  onAttachedRemove, onAttachedSettingsChange, onAttachedMove, onAttachedResize, onAttachedDrop,
}: {
  surface: Surface;
  items: PushedItem[];
  ctx: WListFieldCtx;
  onRemove: (uid: string) => void;
  onMove: (uid: string, x: number, y: number) => void;
  onResize: (uid: string, w: number, h: number, manual: boolean) => void;
  emptyLabel: string;
  minHeight?: number;
  detailsFooter?: ReactNode;
  /* Tools live in a different store than components, but they share this
     canvas — so they are the same card, the same default size and the same
     drag. A tool that behaved differently from the component beside it would
     be two things to learn instead of one. */
  attachedIds?: string[];
  attachedData?: PanelData;
  attachedSettings?: Record<string, WidgetSettings>;
  attachedPositions?: Record<string, AttachedPosition>;
  onAttachedRemove?: (widgetId: string) => void;
  /** Persist what a tool on this canvas stores (its rows, notes, links…).
      Without it the tool forgets everything on reload, and removal has no
      contents to offer a cached deletion for. */
  onAttachedSettingsChange?: (widgetId: string, patch: WidgetSettings) => void;
  onAttachedMove?: (widgetId: string, x: number, y: number) => void;
  onAttachedResize?: (widgetId: string, w: number, h: number, manual: boolean) => void;
  /** A tool dragged straight from the panel onto the canvas. */
  /* `x`/`y` are where on the board the tool was dropped, in board
     coordinates. Without them a drop had no position at all and the tool was
     auto-flowed to the end of the stack however carefully it was aimed —
     which is why it always appeared at the bottom. */
  onAttachedDrop?: (widgetId: string, x?: number, y?: number) => void;
}) {
  /* Pushed components live in the signed-in person's own preferences, so
     anyone may remove what they pushed (see `useCanRemoveOwnItems`). */
  const canRemove = useCanRemoveOwnItems();
  const items = savedItems.filter(item => Object.hasOwn(WLIST_FIELD_BY_ID, item.fieldId));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(1200);
  const [dragUid, setDragUid] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* Real rendered heights. Without these a card is drawn at a constant 300px
     whatever it holds, which is what leaves dead space under a short one. */
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const measureObservers = useRef(new Map<string, ResizeObserver>());
  const measureRef = useCallback((id: string) => (node: HTMLDivElement | null) => {
    const existing = measureObservers.current.get(id);
    if (existing) { existing.disconnect(); measureObservers.current.delete(id); }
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
    measureObservers.current.set(id, ro);
  }, []);
  useEffect(() => () => {
    measureObservers.current.forEach(ro => ro.disconnect());
    measureObservers.current.clear();
  }, []);

  const footerCardId = detailsFooter ? items.find(item => item.fieldId === "profile.details")?.uid : undefined;
  const cardHeight = (item: PushedItem) => {
    const savedHeight = item.manual ? item.h : undefined;
    const renderedHeight = measured[item.uid];
    return item.uid === footerCardId
      ? renderedHeight ?? savedHeight ?? CARD_H
      : savedHeight ?? renderedHeight ?? CARD_H;
  };

  /* Positions are resolved once per render so both the auto-flow and the
     canvas height below agree on where every card is.

     A stored height is honoured ONLY when the user set it by hand: presets and
     the old auto-placement both wrote heights with `manual: false`, and reading
     those back would pin every card at 300px along with the dead space. */
  /* Cards that already have a place keep it; everything else is stacked into
     the free space beneath them at its real measured height — the same
     shortest-column auto-flow the SOP board uses, so a new card lands in a gap
     instead of at an index-based guess that can sit on top of something.
     Wide cards take the whole lane and a row of their own. */
  const alreadyPlaced: PlacedBox[] = items
    .filter(it => it.x !== undefined && it.y !== undefined)
    .map(it => ({
      id: it.uid,
      x: it.x!,
      y: it.y!,
      w: it.w ?? (WLIST_FIELD_BY_ID[it.fieldId]?.wide ? Math.max(MIN_W, width - GAP) : CARD_W),
      h: cardHeight(it),
    }));
  const unplacedIds = items.filter(it => it.x === undefined || it.y === undefined).map(it => it.uid);
  /* No special height for a whole-tab card: this surface already MEASURES each
     card's real rendered height (`measured[uid]`) and lays out against that, so
     a tab's worth of content sizes itself correctly without being told to. */
  const wideIds = new Set(
    items.filter(it => WLIST_FIELD_BY_ID[it.fieldId]?.wide).map(it => it.uid),
  );
  /* Auto-flow packs around a card's REAL width. A card that was resized but
     never dragged still has no x/y, so it is laid out here — and it is drawn
     at its stored width below, not the default one. Without telling the packer
     that, it reserves a default column for a card that occupies more and the
     next card is placed underneath it. */
  const autoSizes: Record<string, { w?: number; h?: number }> = {};
  for (const it of items) {
    if (it.x !== undefined && it.y !== undefined) continue;
    if (it.w !== undefined || it.manual) autoSizes[it.uid] = { w: it.w, h: it.manual ? cardHeight(it) : undefined };
  }
  const autoFlow = stackAuto(unplacedIds, alreadyPlaced, width, measured, wideIds, autoSizes);

  const placed = items.map(item => {
    const auto = autoFlow.get(item.uid);
    return {
      item,
      x: item.x ?? auto?.x ?? 0,
      y: item.y ?? auto?.y ?? 0,
      w: item.w ?? auto?.w ?? (WLIST_FIELD_BY_ID[item.fieldId]?.wide ? Math.max(MIN_W, width - GAP) : CARD_W),
      h: cardHeight(item),
    };
  });


  /* The boxes the board is drawing RIGHT NOW, kept in a ref so the pointer
     handlers can read real geometry without being re-created every render.
     Declared here rather than beside the layout that fills it: the handlers
     below name it in their dependency arrays, which are evaluated during
     render, so a later `const` would be in the temporal dead zone. */
  const boxesRef = useRef<PlacedBox[]>([]);

  /* Committing what the live repel showed needs to reach the right store: a
     pushed component and an attached tool are two different callbacks. */
  const commitMoved = useCallback((moved: Map<string, { x: number; y: number }>, anchorId: string) => {
    moved.forEach((pos, id) => {
      if (id === anchorId) return;
      if (id.startsWith("tool:")) onAttachedMove?.(id.slice(5), pos.x, pos.y);
      else onMove(id, pos.x, pos.y);
    });
  }, [onMove, onAttachedMove]);

  const startDrag = useCallback((
    e: React.PointerEvent, uid: string, x0: number, y0: number,
    commit?: (x: number, y: number) => void,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const card = (e.currentTarget as HTMLElement).closest("[data-push-card]") as HTMLElement | null;
    if (!card) return;
    const handle = e.currentTarget as Element;
    try { (handle as any).setPointerCapture?.(e.pointerId); } catch { /* not fatal */ }

    const startX = e.clientX, startY = e.clientY;
    let next = { x: x0, y: y0 };
    let frame = 0;
    /* Pixels the surface has auto-scrolled under the card during this drag.
       Added to the card's board-space Y, or it would slide out from under the
       pointer exactly as fast as the page moves. */
    let scrolled = 0;
    let lastX = startX;
    let lastY = startY;

    /* The dragged card's own box, and every sibling's node, captured ONCE at
       drag start — looking either up per frame would cost a layout read in the
       middle of the gesture. */
    const self = boxesRef.current.find(b => b.id === uid);
    const selfW = self?.w ?? CARD_W;
    const selfH = self?.h ?? CARD_H;
    const nodes = new Map<string, HTMLElement>();
    containerRef.current?.querySelectorAll<HTMLElement>("[data-card-id]").forEach(el => {
      const id = el.dataset.cardId;
      if (id) nodes.set(id, el);
    });
    let pushed = new Map<string, { x: number; y: number }>();

    const paint = () => {
      frame = 0;
      next = {
        x: Math.max(0, x0 + (lastX - startX)),
        y: Math.max(0, y0 + (lastY - startY) + scrolled),
      };
      card.style.left = `${next.x}px`;
      card.style.top = `${next.y}px`;

      /* Live repel — neighbours get out of the way WHILE the card is moving,
         exactly as the SOP board and the Designer's Option 1 canvas do.
         Waiting for release makes the board jump once at the end instead of
         opening up as you approach. Sibling positions are written straight to
         the DOM for the same reason the dragged card's are: no React render
         per pointer move. State is committed once, on release. */
      pushed = repelOverlaps(
        boxesRef.current.map(b =>
          b.id === uid ? { ...b, x: next.x, y: next.y, w: selfW, h: selfH } : { ...b },
        ),
        uid,
      );
      pushed.forEach((pos, id) => {
        if (id === uid) return;
        const el = nodes.get(id);
        if (el) { el.style.left = `${pos.x}px`; el.style.top = `${pos.y}px`; }
      });
    };
    /* Carry a card to the bottom of a board taller than the view and the page
       now follows, instead of the drag dead-ending at the edge. */
    const autoScroll = startEdgeAutoScroll(findScrollParent(card), dy => {
      scrolled += dy;
      if (!frame) frame = requestAnimationFrame(paint);
    });

    const onPointerMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      autoScroll.point(ev.clientY);
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onPointerUp = () => {
      autoScroll.stop();
      if (frame) cancelAnimationFrame(frame);
      next = {
        x: Math.max(0, x0 + (lastX - startX)),
        y: Math.max(0, y0 + (lastY - startY) + scrolled),
      };
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      setDragUid(null);
      const x = Math.round(next.x), y = Math.round(next.y);
      if (commit) commit(x, y); else onMove(uid, x, y);
      /* Commit exactly what the live repel already showed, so the board does
         not re-settle differently the instant the pointer is released. */
      commitMoved(pushed, uid);
    };
    setDragUid(uid);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  }, [onMove, commitMoved]);

  /* Eight edges and corners, like the SOP board and the customer popup itself.
     A single bottom-right grip means a card can only ever grow down-and-right,
     so getting a card to the size and place you want takes a resize AND a move.
     "n"/"w" shift the origin as well, because dragging a top or left edge has to
     keep the opposite edge pinned — otherwise the card slides away from the
     pointer instead of growing towards it. */
  const startResize = useCallback((
    e: React.PointerEvent, uid: string, dir: string,
    from: { x: number; y: number; w: number; h: number },
    commit?: (w: number, h: number) => void,
    commitPos?: (x: number, y: number) => void,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const card = (e.currentTarget as HTMLElement).closest("[data-push-card]") as HTMLElement | null;
    if (!card) return;
    const detailsPane = card.querySelector<HTMLElement>(":scope > [data-details-pane]");
    const w0 = from.w, h0 = detailsPane?.offsetHeight ?? from.h;
    try { (e.currentTarget as any).setPointerCapture?.(e.pointerId); } catch { /* not fatal */ }

    const startX = e.clientX, startY = e.clientY;
    let next = { w: w0, h: h0 };
    let pos = { x: from.x, y: from.y };
    let frame = 0;
    const paint = () => {
      frame = 0;
      card.style.width = `${next.w}px`;
      if (detailsPane) detailsPane.style.maxHeight = `${next.h}px`;
      else card.style.height = `${next.h}px`;
      card.style.left = `${pos.x}px`;
      card.style.top = `${pos.y}px`;
    };
    const onPointerMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let w = next.w, h = next.h, x = pos.x, y = pos.y;
      if (dir.includes("e")) w = Math.max(MIN_W, w0 + dx);
      if (dir.includes("s")) h = Math.max(MIN_H, h0 + dy);
      /* Dragging a west or north edge moves the origin too, so the opposite
         edge stays pinned and the card grows towards the pointer. Clamped at 0
         so it cannot be pushed off the board. */
      if (dir.includes("w")) { w = Math.max(MIN_W, w0 - dx); x = Math.max(0, from.x + (w0 - w)); }
      if (dir.includes("n")) { h = Math.max(MIN_H, h0 - dy); y = Math.max(0, from.y + (h0 - h)); }
      next = { w, h };
      pos = { x, y };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onPointerUp = () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      const w = Math.round(next.w), h = Math.round(next.h);
      if (detailsPane) {
        card.style.width = `${w}px`;
        detailsPane.style.maxHeight = `${h}px`;
      }
      const settledHeight = detailsPane ? card.offsetHeight : h;
      if (commit) commit(w, h); else onResize(uid, w, h, true);
      if (pos.x !== from.x || pos.y !== from.y) {
        if (commitPos) commitPos(Math.round(pos.x), Math.round(pos.y));
        else onMove(uid, Math.round(pos.x), Math.round(pos.y));
      }
      /* A card grown into its neighbour has to push that neighbour clear, with
         the RESIZED card as the anchor. Without this the only thing settling
         the board was the render-time pass, whose anchor is "" — so the card
         the user had just deliberately sized was as likely to be the one moved
         as the one it grew into. */
      commitMoved(
        repelOverlaps(
          boxesRef.current.map(b =>
            b.id === uid ? { ...b, x: Math.round(pos.x), y: Math.round(pos.y), w, h: settledHeight } : { ...b },
          ),
          uid,
        ),
        uid,
      );
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  }, [onResize, onMove, commitMoved]);

  /* Tools take the slots after the components, so the two kinds auto-flow into
     one sequence instead of stacking on top of each other. */
  const placedTools = attachedIds.map((widgetId, i) => {
    const saved = attachedPositions[widgetId];
    const auto = autoPosition(items.length + i, width);
    return {
      widgetId,
      x: saved?.x ?? auto.x,
      y: saved?.y ?? auto.y,
      /* The shared tool box — the same 300 × 240 the Designer's Option 1
         canvas starts a tool at. This was a 420-wide component card, so the
         same tool was one size here and another there. */
      w: saved?.w ?? TOOL_CARD_W,
      h: (saved?.manual ? saved?.h : undefined) ?? measured[`tool:${widgetId}`] ?? TOOL_CARD_H,
    };
  });

  /* ── Repel, resolved on every render ──────────────────────────────────────
     Cards are freely positioned, so two can end up on the same pixels and one
     buries the other — and a board that is never dragged would stay that way.
     Every render settles the whole set top-down: the higher card holds its
     place, the lower one yields. Display-only, so the user's own coordinates
     are left untouched in state and only the DRAWN position is corrected. */
  const resolvedPos = (() => {
    const boxes: PlacedBox[] = [
      ...placed.map(p => ({ id: p.item.uid, x: p.x, y: p.y, w: p.w, h: p.h })),
      ...placedTools.map(p => ({ id: `tool:${p.widgetId}`, x: p.x, y: p.y, w: p.w, h: p.h })),
    ];
    return repelOverlaps(boxes, "");
  })();
  const posOf = (id: string, fallback: { x: number; y: number }) => resolvedPos.get(id) ?? fallback;

  /* Filled below, once the board's own geometry has been computed. */
  boxesRef.current = [
    ...placed.map(p => ({ id: p.item.uid, ...posOf(p.item.uid, p), w: p.w, h: p.h })),
    ...placedTools.map(p => ({
      id: `tool:${p.widgetId}`,
      ...posOf(`tool:${p.widgetId}`, p),
      w: p.w,
      h: p.h,
    })),
  ];

  /* The canvas grows to whatever has been dragged furthest down, so a card near
     the bottom is never clipped. Measured AFTER the repel pass, or it would size
     the board to positions the renderer is about to correct. */
  const bottomGutter = footerCardId ? 0 : GAP;
  const contentHeight = placed.reduce((max, p) => Math.max(max, posOf(p.item.uid, p).y + p.h + bottomGutter), 0);

  const toolHeight = placedTools.reduce(
    (max, p) => Math.max(max, posOf(`tool:${p.widgetId}`, p).y + p.h + bottomGutter), 0,
  );
  const [isDropOver, setDropOver] = useState(false);

  return (
    <div
      ref={containerRef}
      data-push-surface={surface}
      onDragOver={e => { if (onAttachedDrop && isWidgetDrag(e)) { e.preventDefault(); setDropOver(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropOver(false); }}
      onDrop={e => {
        if (!onAttachedDrop || !isWidgetDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setDropOver(false);
        const widgetId = e.dataTransfer.getData("widgetId") || e.dataTransfer.getData("widgetid");
        if (!widgetId) return;
        /* Land WHERE it was dropped: centred on the pointer horizontally and
           hung just below it, which is where a dragged card looks like it is
           being held. */
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) { onAttachedDrop(widgetId); return; }
        onAttachedDrop(
          widgetId,
          Math.max(0, Math.round(e.clientX - rect.left - TOOL_CARD_W / 2)),
          Math.max(0, Math.round(e.clientY - rect.top - 24)),
        );
      }}
      className={`relative w-full [overflow-x:clip] rounded-2xl transition-colors ${
        isDropOver ? "outline outline-2 outline-dashed outline-indigo-500/60" : ""
      }`}
      style={{ minHeight: Math.max(minHeight, contentHeight, toolHeight) }}
    >
      {/* An empty board is simply empty. The placeholder only appears if a
          caller actually supplies a message worth showing. */}
      {!items.length && !attachedIds.length && emptyLabel && (
        <div className="flex min-h-[220px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-dark-border2 bg-dark-bg/30 p-6 text-center">
          <p className="max-w-[420px] text-[11px] leading-relaxed text-dark-text3">{emptyLabel}</p>
        </div>
      )}

      {placed.map(({ item, x, y, w, h }) => {
        const def = WLIST_FIELD_BY_ID[item.fieldId];
        if (!def) return null;
        const Body = def.Body;
        const dragging = dragUid === item.uid;
        const detailsCard = item.fieldId === "profile.details" || item.fieldId === "profile.main";
        const inlineDetails = Boolean(ctx.renderDetailsSlot) && detailsCard;
        const hasFooter = item.uid === footerCardId;
        const savedHeight = item.manual ? item.h : undefined;
        const cardActions = <>
          {item.manual === true && (
            <button
              type="button"
              aria-label={`Reset ${def.label} to its default size`}
              title={`Reset ${def.label} to its default size`}
              onClick={() => onResize(
                item.uid,
                WLIST_FIELD_BY_ID[item.fieldId]?.wide ? Math.max(MIN_W, width - GAP) : CARD_W,
                measured[item.uid] ?? CARD_H,
                false,
              )}
              className="shrink-0 grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-dark-border bg-dark-bg2/90 text-dark-text3 opacity-0 shadow-sm transition-all duration-150 hover:border-indigo-300 hover:text-indigo-600 focus-visible:opacity-100 group-hover:opacity-100 dark:hover:text-dark-accent"
            >
              <RotateCcw size={12} />
            </button>
          )}
          {canRemove && !(def.permanent && surface === "overview2") && (
            <button
              type="button"
              aria-label={`Remove ${def.label}`}
              onClick={() => onRemove(item.uid)}
              className="shrink-0 grid h-6 w-6 cursor-pointer place-items-center rounded-md border border-dark-border bg-dark-bg2/90 text-dark-text3 opacity-0 shadow-sm transition-all duration-150 hover:border-rose-300 hover:text-rose-400 focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Trash2 size={12} />
            </button>
          )}
        </>;
        const dragControl = (
          <button
            type="button"
            title="Drag to move"
            aria-label={`Drag to move ${def.label}`}
            onPointerDown={e => startDrag(e, item.uid, x, y)}
            className={`${inlineDetails ? "absolute top-0.5 left-0 z-30" : "shrink-0"} grid h-6 w-6 cursor-grab place-items-center rounded-md border border-dark-border bg-dark-bg2/90 text-dark-text3 opacity-0 shadow-sm transition-all duration-150 hover:text-indigo-600 focus-visible:opacity-100 active:cursor-grabbing group-hover:opacity-100 dark:hover:text-dark-accent`}
          >
            <GripVertical size={12} />
          </button>
        );
        return (
          <div
            key={item.uid}
            data-push-card
            data-card-id={item.uid}
            ref={measureRef(item.uid)}
            style={{
              position: "absolute",
              left: posOf(item.uid, { x, y }).x,
              top: posOf(item.uid, { x, y }).y,
              width: w,
              /* No height unless the user chose one — the card takes the height
                 of the body inside it, which is what removes the dead space. */
              height: hasFooter ? undefined : savedHeight,
            }}
            /* No frame of its own: each body draws its own tinted box, so a
               border here produced a box inside a box, and a header here printed
               the component's name a second time. The card contributes position,
               size and the hover controls — nothing the body already provides. */
            className={`group relative flex flex-col overflow-visible rounded-2xl ${inlineDetails ? "[&_[data-customer-details-header]]:pl-8" : ""} ${
              dragging ? "z-30 ring-2 ring-indigo-500/40" : "z-10"
            }`}
          >
            {inlineDetails && dragControl}

            <div data-details-pane={hasFooter || undefined}
              className={hasFooter ? "min-w-0 overflow-auto" : "min-h-0 min-w-0 flex-1 overflow-hidden"}
              style={inlineDetails ? { maxWidth: width, maxHeight: hasFooter ? savedHeight : undefined } : undefined}>
              <Body ctx={inlineDetails ? { ...ctx, detailsSlot: ctx.renderDetailsSlot!(cardActions, item.fieldId) } : { ...ctx, cardControls: { drag: dragControl, actions: cardActions } }} />
            </div>
            {hasFooter && <div className="mt-3" style={{ maxWidth: width }}>{detailsFooter}</div>}

            {RESIZE_EDGES.map(hd => (
              <div
                key={hd.dir}
                title={`Resize ${def.label}`}
                onPointerDown={e => startResize(e, item.uid, hd.dir, {
                  x: posOf(item.uid, { x, y }).x,
                  y: posOf(item.uid, { x, y }).y,
                  w, h,
                })}
                className={`absolute z-20 ${hd.className} ${hd.cursor}`}
                aria-hidden
              />
            ))}
            {/* A visible corner grip, so "this can be resized" stays discoverable
                without hunting for an invisible edge. */}
            <span aria-hidden className="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 rounded-sm border-b-2 border-r-2 border-dark-text3 opacity-0 transition-opacity group-hover:opacity-100" />
          </div>
        );
      })}

      {/* Tools, as cards. Same frame, same default size, same drag handle as a
          component — the canvas should not care which store a card came from. */}
      {placedTools.map(({ widgetId, x, y, w, h }) => {
        const def = REGISTRY_BY_ID[widgetId];
        if (!def) return null;
        const Body = def.Body;
        const dragging = dragUid === `tool:${widgetId}`;
        return (
          <div
            key={`tool_${widgetId}`}
            data-push-card
            data-card-id={`tool:${widgetId}`}
            ref={measureRef(`tool:${widgetId}`)}
            style={{
              position: "absolute",
              left: posOf(`tool:${widgetId}`, { x, y }).x,
              top: posOf(`tool:${widgetId}`, { x, y }).y,
              width: w,
              ...(attachedPositions[widgetId]?.manual && attachedPositions[widgetId]?.h
                ? { height: attachedPositions[widgetId]!.h }
                : {}),
            }}
            className={`group flex flex-col overflow-hidden rounded-2xl border border-dark-border2 bg-dark-bg2 shadow-[0_1px_2px_rgba(15,23,42,0.05)] ${
              dragging ? "z-30 shadow-2xl ring-2 ring-indigo-500/40" : "z-10"
            }`}
          >
            <div className="flex shrink-0 items-center gap-1.5 border-b border-dark-border/60 px-2 py-1.5">
              <button
                type="button"
                title="Drag to move"
                aria-label={`Drag to move ${def.label}`}
                onPointerDown={e => startDrag(e, `tool:${widgetId}`, x, y, (nx, ny) => onAttachedMove?.(widgetId, nx, ny))}
                /* Always visible, at the Designer's own `opacity-60`. It was
                   hover-only, which meant the one thing telling you a card can
                   be picked up was invisible until you were already on it —
                   and the Designer, which is the model here, shows it. */
                className="cursor-grab rounded p-0.5 text-dark-text3 opacity-60 transition-all duration-150 hover:text-indigo-600 hover:opacity-100 active:cursor-grabbing dark:hover:text-dark-accent"
              >
                <GripVertical size={13} />
              </button>
              <def.Icon className={`h-3 w-3 shrink-0 ${def.accent}`} />
              <span className="min-w-0 flex-1 truncate text-[10px] font-bold uppercase tracking-wider text-dark-text2">
                {def.label}
              </span>
              {/* Reset size — only once this tool has actually been resized.
                  Same `manual` gate and same `manual: false` restore as the
                  component cards on this board. */}
              {attachedPositions[widgetId]?.manual === true && onAttachedResize && (
                <button
                  type="button"
                  aria-label={`Reset ${def.label} to its default size`}
                  title={`Reset ${def.label} to its default size`}
                  /* The default a freshly dropped tool gets, not the size it
                     was dragged to — see the component card above. */
                  onClick={() => onAttachedResize(widgetId, TOOL_CARD_W, measured[`tool:${widgetId}`] ?? TOOL_CARD_H, false)}
                  className="cursor-pointer rounded p-0.5 text-dark-text3 opacity-0 transition-all hover:text-indigo-600 focus-visible:opacity-100 group-hover:opacity-100 dark:hover:text-dark-accent"
                >
                  <RotateCcw size={13} />
                </button>
              )}
              {onAttachedRemove && (
                <button
                  type="button"
                  aria-label={`Remove ${def.label}`}
                  onClick={() => onAttachedRemove(widgetId)}
                  className="cursor-pointer rounded p-0.5 text-dark-text3 opacity-0 transition-all hover:text-rose-400 focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-2">
              {/* One broken tool must not take the canvas down with it. */}
              <WidgetBoundary label={def.label} onReset={() => onAttachedRemove?.(widgetId)}>
                <Body
                  settings={{ ...def.defaults, ...(attachedSettings[widgetId] || {}) }}
                  data={attachedData ?? { items: [], stages: [], connectionKey: "" }}
                  onSettingsChange={patch => onAttachedSettingsChange?.(widgetId, patch)}
                />
              </WidgetBoundary>
            </div>

            {onAttachedResize && (
              <>
                {RESIZE_EDGES.map(hd => (
                  <div
                    key={hd.dir}
                    title={`Resize ${def.label}`}
                    onPointerDown={e => startResize(
                      e,
                      `tool:${widgetId}`,
                      hd.dir,
                      { x: posOf(`tool:${widgetId}`, { x, y }).x, y: posOf(`tool:${widgetId}`, { x, y }).y, w, h },
                      (nw, nh) => onAttachedResize(widgetId, nw, nh, true),
                      (nx, ny) => onAttachedMove?.(widgetId, nx, ny),
                    )}
                    className={`absolute z-20 ${hd.className} ${hd.cursor}`}
                    aria-hidden
                  />
                ))}
                <span aria-hidden className="pointer-events-none absolute bottom-1.5 right-1.5 h-2 w-2 rounded-sm border-b-2 border-r-2 border-dark-text3 opacity-0 transition-opacity group-hover:opacity-100" />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
