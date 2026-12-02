import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isWidgetDrag } from "./AttachedWidgets";

/* ── Drop anywhere in a tab ────────────────────────────────────────────────
 * Asking someone to hit a 12px strip between two sections is asking too much:
 * the pointer has to land inside a band thinner than the cursor itself, and
 * missing it looks exactly like the feature being broken. That is why drops
 * "only worked sometimes" and why some tabs felt like they refused them
 * outright.
 *
 * The whole tab body is the target now. Wherever the pointer is, this finds the
 * NEAREST section boundary and routes the drop there — the same behaviour a
 * text editor gives you when you drag a paragraph: you aim roughly, and it
 * settles precisely. The gaps stay exactly where they were; they are markers
 * that show which boundary is currently chosen, not targets you must hit.
 */

type Ctx = { armed: boolean; activeSlot: string | null };
const ToolDropCtx = createContext<Ctx>({ armed: false, activeSlot: null });

/** Read by each gap so it can show itself as the chosen boundary. */
export const useToolDrop = () => useContext(ToolDropCtx);

export default function ToolDropArea({
  children,
  onAdd,
  onMoveSlot,
  className = "",
}: {
  children: ReactNode;
  onAdd: (slotKey: string, widgetId: string) => void;
  onMoveSlot: (fromSlot: string, toSlot: string, widgetId: string) => void;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [armed, setArmed] = useState(false);
  const [activeSlot, setActiveSlot] = useState<string | null>(null);

  /* ── Disarm from the WINDOW, not just from this area ────────────────────
     `dragleave`/`drop` on this element are not enough to know a drag is over.
     A tool dropped on the Overview board inside this area is handled there and
     the event is stopped, so this area's own `drop` never fires; a drag
     abandoned outside the window never fires one either. Either way `armed`
     stayed true and the "Drop here" marker sat on screen for good, with
     nothing being dragged.
     `drop` and `dragend` both bubble to the window from whatever ended the
     drag, so listening there releases the indicator in every case. */
  useEffect(() => {
    if (!armed) return;
    const clear = () => { setArmed(false); setActiveSlot(null); };
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, [armed]);

  /** The boundary whose centre is closest to the pointer. */
  const nearestSlot = useCallback((clientY: number): string | null => {
    const host = hostRef.current;
    if (!host) return null;
    const marks = Array.from(host.querySelectorAll<HTMLElement>("[data-tool-gap]"));
    if (!marks.length) return null;
    let best: { key: string; dist: number } | null = null;
    for (const m of marks) {
      const key = m.dataset.toolGap;
      if (!key) continue;
      const box = m.getBoundingClientRect();
      const dist = Math.abs(clientY - (box.top + box.height / 2));
      if (!best || dist < best.dist) best = { key, dist };
    }
    return best?.key ?? null;
  }, []);

  return (
    <ToolDropCtx.Provider value={{ armed, activeSlot }}>
      <div
        ref={hostRef}
        className={className}
        onDragOver={e => {
          if (!isWidgetDrag(e)) return;
          // Without preventDefault the browser refuses the drop entirely.
          e.preventDefault();
          /* Match the drag's own intent: a "move"-only drag is incompatible
             with a "copy" dropEffect and the browser silently rejects it. */
          e.dataTransfer.dropEffect = Array.from(e.dataTransfer.types)
            .some(t => t.toLowerCase() === "fromslot") ? "move" : "copy";
          if (!armed) setArmed(true);
          const slot = nearestSlot(e.clientY);
          if (slot !== activeSlot) setActiveSlot(slot);
        }}
        onDragLeave={e => {
          // Fires when crossing onto a child too; only clear on a real exit.
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setArmed(false);
          setActiveSlot(null);
        }}
        onDrop={e => {
          if (!isWidgetDrag(e)) return;
          e.preventDefault();
          const slot = nearestSlot(e.clientY) ?? activeSlot;
          setArmed(false);
          setActiveSlot(null);
          if (!slot) return;
          const widgetId = e.dataTransfer.getData("widgetId");
          if (!widgetId) return;
          const fromSlot = e.dataTransfer.getData("fromSlot");
          if (fromSlot === slot) return;                 // dropped back on itself
          if (fromSlot) onMoveSlot(fromSlot, slot, widgetId);
          else onAdd(slot, widgetId);
        }}
      >
        {children}
      </div>
    </ToolDropCtx.Provider>
  );
}
