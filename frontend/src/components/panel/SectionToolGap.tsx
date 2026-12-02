import { useEffect, useRef, useState } from "react";
import { CornerDownRight, GripVertical, RotateCcw, Trash2 } from "lucide-react";
import { useToolDrop } from "./ToolDropArea";
import { useCanRemoveOwnItems } from "../../hooks/useCanRemoveOwnItems";
import { REGISTRY_BY_ID } from "./registry";
import { ResizableToolContainer } from "./ResizableToolContainer";
import { WidgetBoundary } from "./WidgetBoundary";
import type { PanelData, WidgetSettings } from "./types";

/* ── A tool landing strip, between two sections ────────────────────────────
 * Shared by the SOP task popup and the W List customer popup. One component
 * rather than a copy each: the drop contract (widgetId + fromSlot), the
 * move-vs-add rule and the collapsed-when-empty behaviour are identical in
 * both, and two copies would drift the first time either was fixed.
 *
 * Every tab gets one of these in each gap between sections,
 * so a tool can be dragged out of the Tools panel and dropped exactly where it
 * is wanted rather than only onto the Overview board.
 *
 * It is INVISIBLE until a tool is actually dragged over it, and takes no
 * vertical space when empty — a permanent row of dashed "drop here" boxes
 * between every section would cost more room than the sections themselves.
 * Once something has been dropped it renders in the flow, full width, exactly
 * like a section.
 *
 * ── Sizing: the DESIGNER'S container, not a second one ───────────────────
 * A tool dropped in a gap used to be a plain full-width div with no box and no
 * handles, so it stretched the whole tab and could not be resized — while the
 * same widget dropped into the Designer's Option 1 tabs was a bounded, properly
 * resizable card. Two behaviours for one widget, decided only by where it
 * landed.
 *
 * The card below is now the SAME card `AttachedWidgetSlot` draws for the
 * Designer, down to the wrapper: `ResizableToolContainer` with
 * `surface="attached"` at `w-full md:w-[calc(50%-0.375rem)]` inside a
 * `flex flex-wrap gap-3` row. That is what makes a Calendar here the same
 * shape, the same half-lane width and the same object as a Calendar there —
 * including the drag-to-resize edges, the double-click reset and the keyboard
 * resize, which come from that component rather than being re-implemented.
 *
 * Sizes persist through the widget SETTINGS store (`${slotKey}_${widgetId}`),
 * which is the store `ResizableToolContainer` reads and writes — deliberately
 * not the boards' `positions` store, because a free canvas card owns an x/y/w/h
 * box and a card in a flow owns only its size.
 */

export default function SectionToolGap({
  slotKey,
  ids,
  data,
  onRemove,
  settings = {},
  onSettings,
  canEdit = true,
}: {
  slotKey: string;
  ids: string[];
  data?: PanelData;
  onRemove: (slotKey: string, widgetId: string) => void;
  /* The widget settings store, keyed `${slotKey}_${widgetId}` exactly as the
     Designer's slot keys it. This is where `ResizableToolContainer` keeps a
     card's chosen width and height, so wiring it is what makes the resize
     persist. Optional, so an unwired caller still renders. */
  settings?: Record<string, WidgetSettings>;
  onSettings?: (settingsKey: string, patch: WidgetSettings) => void;
  canEdit?: boolean;
}) {
  const editAccessRef = useRef(canEdit);
  editAccessRef.current = canEdit;
  const changeSettings = (key: string, patch: WidgetSettings) => { if (editAccessRef.current) onSettings?.(key, patch); };
  /* Remove control follows `useCanRemoveOwnItems` (own preferences, so anyone
     may remove what they added); `useAttachedWidgets` enforces it again. */
  const canRemove = useCanRemoveOwnItems();
  /* Which card is in flight, so it can fade while it is being carried.
     ── Why it used to get STUCK faded ──────────────────────────────────────
     `onDragEnd` fires on the drag SOURCE. Dragging a tool onto another tab
     switches that tab, which unmounts the source mid-drag — so its `dragEnd`
     never arrived and this state stayed set. The card then rendered at 40%
     for good and looked washed out wherever it landed.

     Cleared from the WINDOW as well: `drop` and `dragend` bubble there from
     whatever element ends the drag, so the fade is released even when the
     element that started it is long gone. */
  const [dragging, setDragging] = useState<string | null>(null);
  useEffect(() => { if (!canEdit) setDragging(null); }, [canEdit]);
  useEffect(() => {
    if (!dragging) return;
    const clear = () => setDragging(null);
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, [dragging]);

  /* The enclosing ToolDropArea says whether a tool is in flight and which
     boundary is currently the nearest to the pointer. A gap therefore no longer
     needs to be hit — the area routes the drop to it — which is the whole point:
     a 12px target was never reasonable to aim at. */
  const { armed, activeSlot } = useToolDrop();
  const over = activeSlot === slotKey;

  return (
    <div
      data-tool-gap={canEdit ? slotKey : undefined}
      /* A MARKER, not a target. It keeps a real 12px of its own space so it can
         always be found and highlighted — including as the last thing in a tab,
         where a zero-height strip had nothing after it to overlap and so could
         never be reached. Its height never changes, so nothing shifts under the
         pointer mid-drag. */
      /* An EMPTY gap with no drag in progress is `hidden`, so it produces no
         box at all — not even the margin its parent's `space-y-*` would give
         it. Two of these plus that spacing is the band of blank space that
         used to sit between the tab strip and the start of every tab.

         `display:none` rather than `h-0` on purpose: a zero-height element is
         still a flex/space-y child and still collects its margin.

         It comes back the instant a drag is ARMED — which is at dragstart,
         before any dragover — so every gap is present and 12px tall for the
         whole of the drag, and nothing shifts under the pointer once it is
         moving. */
      className={`${
        ids.length
          ? "relative z-10 my-3 space-y-3"
          : armed && canEdit
          ? "pointer-events-none relative z-20 h-3"
          : "hidden"
      }`}
    >
      {/* EXACTLY ONE indicator on screen: the boundary nearest the pointer.
          Marking every gap at once — even with a hairline — reads as a dozen
          drop targets competing for one drag, which is noise, not guidance.
          The area already routes the drop to the nearest boundary, so showing
          only that one is both quieter and a truer description of what will
          happen.

          Both are absolutely positioned and `pointer-events-none`, so neither
          adds height or intercepts the drag: the strip itself stays exactly
          12px whatever is being shown, which is what keeps the target still
          under the pointer. */}
      {!ids.length && armed && over && canEdit && (
        <>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-dark-accent shadow-[0_0_0_1px_rgba(99,102,241,0.25),0_2px_8px_-2px_rgba(99,102,241,0.55)]"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute left-1/2 top-1/2 z-10 inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-md border border-dark-accent/40 bg-dark-bg2 px-2 py-[3px] text-[9.5px] font-bold uppercase tracking-[0.07em] text-dark-accent shadow-sm"
          >
            <CornerDownRight size={10} />
            Drop here
          </span>
        </>
      )}

      {/* The Designer's own row: a wrapping flex lane of half-width cards.
          `items-start` so a short tool does not stretch to a tall neighbour. */}
      {ids.length > 0 && (
        <div className="flex flex-wrap items-start gap-3">
          {ids.map(widgetId => {
            const def = REGISTRY_BY_ID[widgetId];
            if (!def) return null;
            const Body = def.Body;
            const settingsKey = `${slotKey}_${widgetId}`;
            const stored = settings[settingsKey];
            const mergedSettings = { ...def.defaults, ...(stored || {}) };
            /* Has this card actually been resized? `customWidth`/`customHeight`
               are written by `ResizableToolContainer` and by nothing else, so
               their presence in the STORED settings — not the merged ones,
               which carry the registry defaults — is exactly the question.
               Same gate as the boards: a reset that is always on screen is a
               button you have to press to discover it does nothing. */
            const resized =
              typeof stored?.customWidth === "number" || typeof stored?.customHeight === "number";
            return (
              <ResizableToolContainer
                key={widgetId}
                enabled={canEdit}
                settings={mergedSettings}
                onSettingsChange={patch => changeSettings(settingsKey, patch)}
                surface="attached"
                /* Half a lane on md and up, exactly as the Designer sizes its
                   attached tools — this is what stops a Calendar spanning the
                   whole tab. Full width below md, where half a lane is too
                   narrow to read. */
                className={`w-full md:w-[calc(50%-0.375rem)] transition-opacity ${
                  dragging === widgetId ? "opacity-40" : "opacity-100"
                }`}
                ariaLabel={`${def.label} attached tool`}
              >
                <div className="group flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-dark-border2 bg-dark-bg2 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.05)] transition-colors hover:border-dark-accent/30">
                  {/* The header is the handle — the same gesture and the same
                      `fromSlot` contract the Designer uses, so a tool can be
                      picked up again and dropped into any other gap or tab.
                      `draggable` sits HERE and not on the whole card so the
                      body's own inputs, selects and text still behave. */}
                  <div
                    draggable={canEdit}
                    onDragStart={e => {
                      if (!editAccessRef.current) { e.preventDefault(); return; }
                      /* "copyMove", not "move": a receiver that sets dropEffect
                         "copy" is incompatible with a "move"-only drag and the
                         browser silently refuses the drop. */
                      e.dataTransfer.effectAllowed = "copyMove";
                      e.dataTransfer.setData("widgetId", widgetId);
                      e.dataTransfer.setData("fromSlot", slotKey);
                      e.dataTransfer.setData("text/plain", widgetId);
                      setDragging(widgetId);
                    }}
                    onDragEnd={() => setDragging(null)}
                    className="mb-2 flex shrink-0 cursor-grab items-center justify-between gap-2 active:cursor-grabbing"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-dark-text3">
                      <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-50" />
                      <def.Icon className="h-3.5 w-3.5 shrink-0 text-dark-accent/70" />
                      <span className="truncate">{def.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                    {/* Back to the size a freshly dropped tool gets. Clearing
                        the two stored dimensions is the whole of it: with
                        neither set the container falls back to its own
                        half-lane width and a content-driven height, which is
                        the default — the same restore the boards perform by
                        clearing `manual`. */}
                    {canEdit && resized && onSettings && (
                      <button
                        type="button"
                        onClick={() => changeSettings(settingsKey, { customWidth: undefined, customHeight: undefined })}
                        title={`Reset ${def.label} to its default size`}
                        aria-label={`Reset ${def.label} to its default size`}
                        className="shrink-0 text-dark-text3 opacity-0 transition-opacity hover:text-indigo-500 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canEdit && canRemove && (
                      <button
                        type="button"
                        onClick={() => { if (editAccessRef.current) onRemove(slotKey, widgetId); }}
                        title={`Remove ${def.label}`}
                        aria-label={`Remove ${def.label}`}
                        className="shrink-0 cursor-pointer text-dark-text3 opacity-0 transition-opacity duration-150 hover:text-rose-500 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    </span>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
                    {/* One broken tool must not take the whole popup with it. */}
                    <WidgetBoundary key={String(canEdit)} label={def.label} onReset={() => changeSettings(settingsKey, { ...def.defaults })}>
                      <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0 m-0">
                      <Body
                        settings={mergedSettings}
                        data={data ?? { items: [], stages: [], connectionKey: "" }}
                        onSettingsChange={patch => changeSettings(settingsKey, patch)}
                      />
                      </fieldset>
                    </WidgetBoundary>
                  </div>
                </div>
              </ResizableToolContainer>
            );
          })}
        </div>
      )}
    </div>
  );
}
