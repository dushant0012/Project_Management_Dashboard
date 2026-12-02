import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GripVertical, Trash2 } from "lucide-react";
import { REGISTRY_BY_ID } from "./registry";
import { ResizableToolContainer } from "./ResizableToolContainer";
import { WidgetBoundary } from "./WidgetBoundary";
import type { PanelData, WidgetSettings } from "./types";
import { ToolDeleteDialog } from "./ToolDeleteDialog";
import { useCanRemoveOwnItems } from "../../hooks/useCanRemoveOwnItems";
import { api } from "../../lib/api";

/* Tools dragged off the side panel and dropped into a modal.

   The Task Tracker grew its own copy of this inside TaskTrackerView; this is
   the same behaviour extracted so a second dashboard does not need a third.
   Persistence mirrors usePanelLayout: localStorage first (synchronous, so a
   reload has it before anything async resolves), then the preferences API so
   it follows the user to another machine. */

const SAVE_DEBOUNCE_MS = 600;

/** Where one attached widget sits on a free-canvas surface (Overview 1/2) —
    same shape `PushedItem` in pushedFields.ts uses for pushed fields, kept
    as its own independent type rather than importing that one so this file
    stays usable outside the designer. Undefined until the card is actually
    dragged or resized for the first time; the canvas falls back to its own
    cascading auto-layout until then, same as a pushed field does. */
export type AttachedPosition = { x?: number; y?: number; w?: number; h?: number; manual?: boolean };

type Store = {
  /** slotKey -> widget ids, where slotKey is `${recordId}_${tabId}`. */
  attached: Record<string, string[]>;
  /** `${slotKey}_${widgetId}` -> that instance's own settings. */
  settings: Record<string, WidgetSettings>;
  /** `${slotKey}_${widgetId}` -> that instance's canvas position, for
      whichever attach points are rendered on a free-form surface (an
      Overview) rather than in the normal document flow of a tab. Unused,
      and harmless, for slots that never render on a canvas. */
  positions: Record<string, AttachedPosition>;
  /** recordKey -> tabs made by dropping a tool on the tab strip. */
  tabs: Record<string, CustomTab[]>;
  /** recordKey -> the tab strip's own order, built-in and custom tab keys
      mixed together. A record with no entry here just reads in the caller's
      default order — this only exists once someone has actually dragged a
      tab, so nothing needs migrating for records that never touched it. */
  tabOrder: Record<string, string[]>;
};

/** How a tool is being taken off a surface.
 *  "temporary" keeps its contents so re-adding it in the same place restores
 *  them; "permanent" erases them. */
export type ToolRemovalMode = "temporary" | "permanent";

/** A tab that exists only because someone dropped a tool onto the tab bar. */
export type CustomTab = { id: string; label: string; widgetId: string };
const EMPTY: Store = { attached: {}, settings: {}, positions: {}, tabs: {}, tabOrder: {} };

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("tdo_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function coerce(value: unknown): Store | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<Store>;
  return {
    attached: v.attached && typeof v.attached === "object" ? v.attached : {},
    settings: v.settings && typeof v.settings === "object" ? v.settings : {},
    positions: v.positions && typeof v.positions === "object" ? v.positions : {},
    tabs: v.tabs && typeof v.tabs === "object" ? v.tabs : {},
    tabOrder: v.tabOrder && typeof v.tabOrder === "object" ? v.tabOrder : {},
  };
}

/** Written by `ResizableToolContainer` into the same settings blob. */
const LAYOUT_ONLY_KEYS = new Set(["customWidth", "customHeight"]);

/** Whether a tool's stored settings hold anything a person would miss — rows,
    notes, typed text — rather than only its defaults. Shape-agnostic: it looks
    at the values, not at a per-tool table that would go stale. */
export function describeStored(stored: WidgetSettings | undefined, widgetId: string) {
  if (!stored || typeof stored !== "object") return { hasData: false, summary: null as string | null };
  const defaults = (REGISTRY_BY_ID[widgetId]?.defaults ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  let meaningful = false;
  for (const [k, v] of Object.entries(stored)) {
    if (LAYOUT_ONLY_KEYS.has(k)) continue; // a card's size is not its contents
    if (JSON.stringify(v) === JSON.stringify(defaults[k])) continue; // untouched
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      meaningful = true;
      parts.push(`${v.length} ${k}`);
    } else if (typeof v === "string") {
      if (!v.trim()) continue;
      meaningful = true;
    } else if (v !== null && v !== undefined) {
      meaningful = true;
    }
  }
  return { hasData: meaningful, summary: parts.length ? parts.slice(0, 2).join(", ") : null };
}

export function useAttachedWidgets(prefKey: string, writeEnabled = true, readEnabled = true) {
  const canWrite = useRef(writeEnabled && readEnabled);
  canWrite.current = writeEnabled && readEnabled;
  const localKey = `tdo.attachedWidgets.${prefKey}`;
  const [store, setStore] = useState<Store>(() => {
    try {
      return coerce(JSON.parse(localStorage.getItem(localKey) || "null")) ?? EMPTY;
    } catch {
      return EMPTY;
    }
  });
  const timer = useRef<number | null>(null);
  const loaded = useRef(false);

  /* The server copy only wins before the user has touched anything, so a slow
     response cannot overwrite an edit made while it was in flight. */
  useEffect(() => {
    if (!readEnabled) return;
    let cancelled = false;
    fetch(`/api/preferences/${prefKey}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled || loaded.current) return;
        const remote = coerce(body?.value);
        if (remote) setStore(remote);
      })
      .catch(() => {
        /* Offline — the local copy already loaded. */
      });
    return () => { cancelled = true; };
  }, [prefKey, readEnabled]);

  useEffect(() => {
    if (!writeEnabled || !readEnabled) return;
    try {
      localStorage.setItem(localKey, JSON.stringify(store));
    } catch {
      /* Quota or private mode; the server copy is still attempted. */
    }
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!canWrite.current) return;
      fetch(`/api/preferences/${prefKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ value: store }),
      }).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [store, localKey, prefKey, writeEnabled, readEnabled]);

  const attach = useCallback((slotKey: string, widgetId: string) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => {
      const existing = prev.attached[slotKey] || [];
      /* One card per tool per slot — dropping the same tool twice is a
         mis-drop, not a request for two copies with divergent settings. */
      if (existing.includes(widgetId)) return prev;
      return { ...prev, attached: { ...prev.attached, [slotKey]: [...existing, widgetId] } };
    });
  }, []);

  /** Take a tool off a surface.
   *
   *  `mode` is the whole feature:
   *
   *  - **"temporary"** leaves `settings[slotKey_widgetId]` and its position
   *    exactly where they are. Dropping the same tool back into the same slot
   *    finds them again — a month later, or a year — because the key is derived
   *    from where the tool IS, not from when it was added.
   *  - **"permanent"** deletes those two entries as well, so the tool comes
   *    back empty and nothing is left behind in the user's preferences.
   *
   *  It defaults to "temporary" so that any caller not yet routed through the
   *  dialog fails SAFE — the worst case is data kept that someone meant to
   *  drop, never data destroyed that someone meant to keep.
   *
   *  Note what this fixes on the permanent side: before today NOTHING in the
   *  codebase ever cleared `settings` or `positions`, so every tool anyone had
   *  ever removed was still sitting in their stored preferences forever. */
  const remove = useCallback((slotKey: string, widgetId: string, mode: ToolRemovalMode = "temporary") => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => {
      const next: Store = {
        ...prev,
        attached: { ...prev.attached, [slotKey]: (prev.attached[slotKey] || []).filter((w) => w !== widgetId) },
      };
      if (mode === "permanent") {
        const key = `${slotKey}_${widgetId}`;
        const settings = { ...prev.settings };
        const positions = { ...prev.positions };
        delete settings[key];
        delete positions[key];
        next.settings = settings;
        next.positions = positions;
      }
      return next;
    });
  }, []);

  /** What is actually stored against this placement, so the dialog can tell a
   *  filled-in tool from one nobody ever touched — and say what it is keeping
   *  rather than promising vaguely that "your data" is safe.
   *
   *  Deliberately shape-agnostic: it counts the rows/notes/links a tool happens
   *  to hold by inspecting arrays in its own settings, rather than carrying a
   *  per-tool table that would go stale the moment a new tool is added. A tool
   *  whose settings are only its defaults reads as empty, which is correct —
   *  there is nothing there a person would miss. */
  const describeSaved = useCallback((slotKey: string, widgetId: string) =>
    describeStored(store.settings[`${slotKey}_${widgetId}`], widgetId), [store.settings]);

  /** Every stored entry belonging to a tool-tab. Pages key a tab's contents
      differently (`${tabId}_${widgetId}`, `${prefix}_${tabId}_main`), but all
      of them contain the tab id — the same match `removeTab` clears by. */
  const tabEntries = useCallback((tabId: string) =>
    Object.fromEntries(Object.entries(store.settings).filter(([k]) => k.includes(tabId))), [store.settings]);

  const describeTab = useCallback((tabId: string, widgetId: string) => {
    const found = Object.values(tabEntries(tabId)).map((v) => describeStored(v, widgetId));
    return {
      hasData: found.some((d) => d.hasData),
      summary: found.map((d) => d.summary).filter(Boolean).join(", ") || null,
    };
  }, [tabEntries]);


  /** Move a placed tool from one slot to another — the drop half of the same
   *  drag gesture that adds a tool from the Tools panel.
   *
   *  Its settings and its size travel with it: both are stored under
   *  `${slotKey}_${widgetId}`, so the keys are re-homed rather than left
   *  behind pointing at a slot the card no longer lives in. */
  const moveToSlot = useCallback((fromSlot: string, toSlot: string, widgetId: string) => {
    if (!canWrite.current) return;
    if (fromSlot === toSlot) return;
    loaded.current = true;
    setStore((prev) => {
      const from = prev.attached[fromSlot] || [];
      if (!from.includes(widgetId)) return prev;
      const target = prev.attached[toSlot] || [];
      if (target.includes(widgetId)) return prev;   // already there — a mis-drop

      const oldKey = `${fromSlot}_${widgetId}`;
      const newKey = `${toSlot}_${widgetId}`;
      const settings = { ...prev.settings };
      const positions = { ...prev.positions };
      if (settings[oldKey]) {
        settings[newKey] = settings[oldKey];
        delete settings[oldKey];
      }
      if (positions[oldKey]) {
        positions[newKey] = positions[oldKey];
        delete positions[oldKey];
      }

      return {
        ...prev,
        settings,
        positions,
        attached: {
          ...prev.attached,
          [fromSlot]: from.filter((w) => w !== widgetId),
          [toSlot]: [...target, widgetId],
        },
      };
    });
  }, []);

  const patchSettings = useCallback((key: string, patch: WidgetSettings) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({ ...prev, settings: { ...prev.settings, [key]: { ...(prev.settings[key] || {}), ...patch } } }));
  }, []);

  /** A card's own free-canvas spot, same "drag commits x/y, resize commits
      w/h" split `pushedFields.ts`'s `move`/`resize` use. */
  const movePosition = useCallback((key: string, x: number, y: number) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({ ...prev, positions: { ...prev.positions, [key]: { ...prev.positions[key], x, y } } }));
  }, []);

  /* `manual` mirrors `pushedFields.ts`'s `resize` — true only for a real
     resize-handle drag, `false` for a preset/auto-placement starting size. */
  const resizePosition = useCallback((key: string, w: number, h: number, manual: boolean = true) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({
      ...prev,
      positions: { ...prev.positions, [key]: { ...prev.positions[key], w, h, manual: manual || undefined } },
    }));
  }, []);

  /* A dropped tool becomes a tab of its own. The id carries the widget id so a
     stored tab still resolves after a reload, and the timestamp keeps two
     drops of the same tool apart. */
  const addTab = useCallback((recordKey: string, widgetId: string, label: string) => {
    if (!canWrite.current) return "";
    loaded.current = true;
    const tab: CustomTab = { id: `custom_${widgetId}_${Date.now()}`, label, widgetId };
    setStore((prev) => ({
      ...prev,
      tabs: { ...prev.tabs, [recordKey]: [...(prev.tabs[recordKey] || []), tab] },
    }));
    return tab.id;
  }, []);

  /** A tool given a tab of its own. Same two modes, same reasoning — a tab is
   *  just another place a tool lives, and its contents are stored under the
   *  same `${slotKey}_${widgetId}` scheme, keyed by the tab id. */
  const removeTab = useCallback((recordKey: string, tabId: string, mode: ToolRemovalMode = "temporary") => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => {
      const tab = (prev.tabs[recordKey] || []).find((t) => t.id === tabId);
      const next: Store = {
        ...prev,
        tabs: { ...prev.tabs, [recordKey]: (prev.tabs[recordKey] || []).filter((t) => t.id !== tabId) },
      };
      if (mode === "permanent" && tab) {
        const settings = { ...prev.settings };
        const positions = { ...prev.positions };
        /* A tab's own slot key is not knowable from here alone, so every entry
           belonging to this tab is matched by prefix — which is also what
           catches a tab that was dragged between records. */
        for (const key of Object.keys(settings)) {
          if (key.includes(tabId)) delete settings[key];
        }
        for (const key of Object.keys(positions)) {
          if (key.includes(tabId)) delete positions[key];
        }
        next.settings = settings;
        next.positions = positions;
      }
      return next;
    });
  }, []);

  /** Replace a record's custom tabs wholesale — for adopting tabs that were
      kept in an older, separate store. */
  const replaceTabs = useCallback((recordKey: string, tabs: CustomTab[]) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({ ...prev, tabs: { ...prev.tabs, [recordKey]: tabs } }));
  }, []);

  /** Store the tab strip's whole order for this record, built-in and custom
      keys together — the caller already knows what order it wants shown
      (it just dragged a tab there), this just remembers it. */
  const reorderTabs = useCallback((recordKey: string, order: string[]) => {
    if (!canWrite.current) return;
    loaded.current = true;
    setStore((prev) => ({ ...prev, tabOrder: { ...prev.tabOrder, [recordKey]: order } }));
  }, []);

  /* ── The ask ──────────────────────────────────────────────
     Built INTO the hook rather than left to each page. Four dashboards and ten
     call sites share this store; a dialog offered as an optional component
     would have been wired into some of them and forgotten in others — and the
     ones that forgot would go on deleting silently. Here `requestRemove` is the
     removal path a surface is given, so every surface asks by construction.

     `canDeleteTools` follows `useCanRemoveOwnItems`: this store is the signed-in
     person's own preferences, so everyone may remove what they added. */
  const canRemove = useCanRemoveOwnItems();
  const [pendingRemoval, setPendingRemoval] = useState<
    | { kind: "tool"; slotKey: string; widgetId: string; whereLabel?: string }
    | { kind: "tab"; recordKey: string; tabId: string; widgetId: string; label: string }
    | null
  >(null);

  useEffect(() => { if (!writeEnabled || !readEnabled) setPendingRemoval(null); }, [writeEnabled, readEnabled]);

  const requestRemove = useCallback((slotKey: string, widgetId: string, whereLabel?: string) => {
    if (!canRemove || !canWrite.current) return;
    setPendingRemoval({ kind: "tool", slotKey, widgetId, whereLabel });
  }, [canRemove]);

  const requestRemoveTab = useCallback((recordKey: string, tabId: string, widgetId: string, label: string) => {
    if (!canRemove || !canWrite.current) return;
    setPendingRemoval({ kind: "tab", recordKey, tabId, widgetId, label });
  }, [canRemove]);

  const saved = useMemo(() => {
    if (!pendingRemoval) return { hasData: false, summary: null as string | null };
    return pendingRemoval.kind === "tool"
      ? describeSaved(pendingRemoval.slotKey, pendingRemoval.widgetId)
      : describeTab(pendingRemoval.tabId, pendingRemoval.widgetId);
  }, [pendingRemoval, describeSaved, describeTab]);

  const finishRemoval = useCallback((mode: ToolRemovalMode) => {
    if (!canWrite.current) return;
    setPendingRemoval((current) => {
      if (!current) return null;

      /* A PERMANENT delete goes to the Recycle Bin first, with everything
         needed to put it back. Only permanent: a temporary delete keeps the
         data exactly where it was, so there is nothing to recover and filling
         the bin with reversible acts would bury the ones that matter.

         The whole settings blob and the card's position travel with it — that
         is the difference between "a Sheet View was deleted" and being able to
         restore the sheet somebody had filled in. Fire-and-forget: a failure to
         record must never block the delete the user asked for. */
      if (mode === "permanent") {
        const isTool = current.kind === "tool";
        const slot = isTool ? current.slotKey : current.recordKey;
        const key = `${slot}_${current.widgetId}`;
        void api.recycleBin.record({
          entity_type: isTool ? "tool" : "tab",
          entity_id: key,
          label: isTool
            ? `${REGISTRY_BY_ID[current.widgetId]?.label || current.widgetId}${current.whereLabel ? ` on ${current.whereLabel}` : ""}`
            : current.label,
          surface: prefKey,
          payload: {
            prefKey,
            slotKey: slot,
            widgetId: current.widgetId,
            tab: current.kind === "tab"
              ? { id: current.tabId, label: current.label, widgetId: current.widgetId }
              : undefined,
            /* A tool's own entry, or — for a tab — every entry belonging to
               it, keyed as stored, so restore can write them straight back. */
            settings: isTool ? store.settings[key] : undefined,
            position: isTool ? store.positions[key] : undefined,
            tabSettings: isTool ? undefined : tabEntries(current.tabId),
          },
        }).catch(() => {});
      }

      if (current.kind === "tool") remove(current.slotKey, current.widgetId, mode);
      else removeTab(current.recordKey, current.tabId, mode);
      return null;
    });
  }, [remove, removeTab, prefKey, store.settings, store.positions, tabEntries]);

  const removalDialog = (
    <ToolDeleteDialog
      open={writeEnabled && readEnabled && pendingRemoval !== null}
      toolLabel={
        pendingRemoval
          ? pendingRemoval.kind === "tab"
            ? pendingRemoval.label
            : REGISTRY_BY_ID[pendingRemoval.widgetId]?.label || "this tool"
          : ""
      }
      hasData={saved.hasData}
      onKeep={() => finishRemoval("temporary")}
      onPurge={() => finishRemoval("permanent")}
      onCancel={() => setPendingRemoval(null)}
    />
  );

  return {
    attached: store.attached,
    settings: store.settings,
    positions: store.positions,
    tabs: store.tabs,
    tabOrder: store.tabOrder,
    attach,
    remove,
    describeSaved,
    /** Ask first. This is the removal path every surface should call. */
    requestRemove,
    requestRemoveTab,
    /** Render once per page, anywhere. */
    removalDialog,
    /** Whether this user may remove tools or components at all. */
    canDeleteTools: canRemove && writeEnabled && readEnabled,
    patchSettings,
    moveToSlot,
    movePosition,
    resizePosition,
    addTab,
    removeTab,
    replaceTabs,
    reorderTabs,
  };
}

export type UseAttachedWidgetsReturn = ReturnType<typeof useAttachedWidgets>;

/** True when the drag carries a panel widget rather than a file or text.
    `dataTransfer.setData` lowercases its format string per spec, so a real
    browser's `.types` array reports "widgetid", never "widgetId" — a plain
    `.includes("widgetId")` silently never matches, `dragover` never calls
    `preventDefault()`, and `drop` then never fires at all. Case-insensitive
    on purpose. */
export const isWidgetDrag = (e: React.DragEvent) =>
  !!e.dataTransfer && Array.from(e.dataTransfer.types).some((t) => t.toLowerCase() === "widgetid");

type SlotProps = {
  canEdit?: boolean;
  slotKey: string;
  /** What this slot is called, shown on the attached-tools header. */
  label: string;
  data: PanelData;
  attached: Record<string, string[]>;
  settings: Record<string, WidgetSettings>;
  onAttach: (slotKey: string, widgetId: string) => void;
  onRemove: (slotKey: string, widgetId: string) => void;
  onSettings: (key: string, patch: WidgetSettings) => void;
  /** Pick a placed tool up and drop it into another slot of the same tab —
      the same gesture used to drag one in from the Tools panel. Omitted, cards
      are not draggable and the slot only accepts new tools. */
  onMoveToSlot?: (fromSlot: string, toSlot: string, widgetId: string) => void;
};

/* The drop target and whatever has already been dropped, in one place: a slot
   with nothing in it is a thin invisible strip that only becomes a landing pad
   while a tool is actually over it, so an empty tab looks untouched. */
export function AttachedWidgetSlot({
  slotKey, label, data, attached, settings, onAttach, onRemove, onSettings, onMoveToSlot, canEdit = true,
}: SlotProps) {
  /* Remove control follows `useCanRemoveOwnItems`; `useAttachedWidgets`
     enforces the same rule on the way through. */
  const canRemove = useCanRemoveOwnItems();
  const [isOver, setIsOver] = useState(false);
  /* The types are readable during a drag even though the values are not, which
     is enough to tell "a tool from the panel" from "a card being moved" and
     label the landing pad accordingly. */
  const [isMove, setIsMove] = useState(false);
  const widgets = attached[slotKey] || [];
  useEffect(() => { if (!canEdit) { setIsOver(false); setIsMove(false); } }, [canEdit]);

  return (
    <div
      data-slot-key={slotKey}
      onDragOver={(e) => {
        if (!canEdit || !isWidgetDrag(e)) return;
        e.preventDefault();
        setIsOver(true);
        setIsMove(Array.from(e.dataTransfer.types).some((t) => t.toLowerCase() === "fromslot"));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) { setIsOver(false); setIsMove(false); }
      }}
      onDrop={(e) => {
        if (!canEdit || !isWidgetDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setIsOver(false);
        setIsMove(false);
        const widgetId = e.dataTransfer.getData("widgetId");
        if (!widgetId) return;
        /* A card already on the page carries where it came from, so the same
           gesture that adds a tool from the panel also MOVES one that is
           already placed. Dropped back on its own slot it is a no-op rather
           than a duplicate. */
        const fromSlot = e.dataTransfer.getData("fromSlot");
        if (fromSlot && fromSlot !== slotKey) {
          onMoveToSlot?.(fromSlot, slotKey, widgetId);
          return;
        }
        if (fromSlot === slotKey) return;
        onAttach(slotKey, widgetId);
      }}
    >
      {widgets.length > 0 && (
        /* No boxed-off "attached controls" wrapper any more — a dropped tool
           reads as just another native card in the flow, in the exact same
           rounded-2xl/border-dark-border2/bg-dark-bg2 chrome
           `PushedFieldsSurface`'s pushed-field cards use, so a Column Filter
           dropped here and a Style field pushed from Info look like the same
           kind of thing, not two different systems glued together. */
        <div className="my-4 flex flex-wrap items-start gap-3">
            {widgets.map((widgetId) => {
              const def = REGISTRY_BY_ID[widgetId];
              if (!def) return null;
              const Body = def.Body;
              const settingsKey = `${slotKey}_${widgetId}`;
              const mergedSettings = { ...def.defaults, ...(settings[settingsKey] || {}) };
              return (
                <ResizableToolContainer
                  key={widgetId}
                  enabled={canEdit}
                  settings={mergedSettings}
                  onSettingsChange={(patch) => { if (canEdit) onSettings(settingsKey, patch); }}
                  surface="attached"
                  className="w-full md:w-[calc(50%-0.375rem)]"
                  ariaLabel={`${def.label} attached tool`}
                >
                  <div className="group flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-dark-border2 bg-dark-bg2 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.05)] transition-colors hover:border-dark-accent/30">
                    {/* The header is the handle. A tool dropped in from the
                        Tools panel can be picked up again by exactly the same
                        gesture and dropped into any other slot on the tab —
                        `fromSlot` is what tells the receiving slot this is a
                        move rather than a new tool. `draggable` sits here and
                        not on the whole card so the body's own inputs, selects
                        and text still behave normally. */}
                    <div
                      draggable={canEdit && Boolean(onMoveToSlot)}
                      onDragStart={(e) => {
                        if (!canEdit) { e.preventDefault(); return; }
                        e.dataTransfer.setData("widgetId", widgetId);
                        e.dataTransfer.setData("fromSlot", slotKey);
                        e.dataTransfer.setData("text/plain", widgetId);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      className={`mb-2 flex shrink-0 items-center justify-between gap-2 ${
                        canEdit && onMoveToSlot ? "cursor-grab active:cursor-grabbing" : ""
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-dark-text3">
                        {canEdit && onMoveToSlot ? (
                          <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-50" />
                        ) : null}
                        <def.Icon className="h-3.5 w-3.5 shrink-0 text-dark-accent/70" />
                        <span className="truncate">{def.label}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                      {canEdit && canRemove && (
                        <button
                          type="button"
                          onClick={() => { if (canEdit) onRemove(slotKey, widgetId); }}
                          title={`Remove ${def.label}`}
                          aria-label={`Remove ${def.label}`}
                          className="cursor-pointer text-dark-text3 opacity-0 transition-opacity duration-150 hover:text-rose-500 group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      </span>
                    </div>
                    <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
                      {/* One broken tool must not take the product modal with it. */}
                      <WidgetBoundary key={canEdit ? "editable" : "readonly"} label={def.label} onReset={() => { if (canEdit) onSettings(settingsKey, { ...def.defaults }); }}>
                        <fieldset disabled={!canEdit} className="contents">
                        <Body
                          settings={mergedSettings}
                          data={data}
                          onSettingsChange={(patch) => { if (canEdit) onSettings(settingsKey, patch); }}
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

      <div
        className={`transition-all duration-200 ${
          isOver
            ? "mb-3 flex h-12 items-center justify-center rounded-xl border-2 border-dashed border-indigo-500 bg-indigo-50/90 text-[11px] font-bold text-indigo-700 dark:border-dark-accent dark:bg-dark-accent/20 dark:text-dark-accent"
            : /* A real, if invisible, hit target — not just a sliver — so a
                 between-sections drop can actually land here. Negative margin
                 keeps it from visibly widening the gap between sections when
                 nothing is being dragged, same trick TaskTrackerView.tsx's
                 own ModalDropZone uses. */
              /* Nine pixels taller than it looks: dropping a card "at the
                 top" means aiming at a gap, so the gap is a generous target
                 even while it is invisible. */
              "-my-3 h-9 overflow-hidden opacity-0"
        }`}
      >
        {isOver && (isMove ? `Drop to move it ${label}` : `Drop to add to ${label}`)}
      </div>
    </div>
  );
}

type CustomTabProps = Omit<SlotProps, "slotKey" | "label"> & {
  tab: CustomTab;
  /** Slot for anything else dropped onto this tab, below the tab's own tool. */
  slotKey: string;
  onRemoveTab: () => void;
};

/* The body of a tab that was created by dropping a tool on the tab bar: that
   tool full-width, then the normal slot so more can be dropped underneath. */
export function CustomTabPanel({ tab, slotKey, onRemoveTab, canEdit = true, ...slot }: CustomTabProps) {
  /* Same admin-only rule as the slot above: a tool given a tab of its own is
     still a tool, and removing it is still an admin act. */
  const canRemove = useCanRemoveOwnItems();
  const def = REGISTRY_BY_ID[tab.widgetId];
  const settingsKey = `${slotKey}_main`;
  const mergedSettings = { ...(def?.defaults || {}), ...(slot.settings[settingsKey] || {}) };

  return (
    <div className="space-y-4">
      <ResizableToolContainer
        enabled={canEdit}
        settings={mergedSettings}
        onSettingsChange={(patch) => { if (canEdit) slot.onSettings(settingsKey, patch); }}
        surface="custom-tab"
        className="w-full"
        ariaLabel={`${def?.label ?? tab.label} custom tab tool`}
      >
        <div className="group flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-dark-border2 bg-dark-bg2 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.05)] transition-colors hover:border-dark-accent/30">
          <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-dark-text3">
              {def ? <def.Icon className="h-3.5 w-3.5 shrink-0 text-dark-accent/70" /> : null}
              <span className="truncate">{def?.label ?? tab.label}</span>
            </span>
            {canEdit && canRemove && (
              <button
                type="button"
                onClick={() => { if (canEdit) onRemoveTab(); }}
                title={`Remove ${tab.label} tab`}
                aria-label={`Remove ${tab.label} tab`}
                className="shrink-0 cursor-pointer text-dark-text3 opacity-0 transition-opacity duration-150 hover:text-rose-500 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
            {def ? (
              <WidgetBoundary key={canEdit ? "editable" : "readonly"} label={def.label} onReset={() => { if (canEdit) slot.onSettings(settingsKey, { ...def.defaults }); }}>
                <fieldset disabled={!canEdit} className="contents">
                <def.Body
                  settings={mergedSettings}
                  data={slot.data}
                  onSettingsChange={(patch) => { if (canEdit) slot.onSettings(settingsKey, patch); }}
                />
                </fieldset>
              </WidgetBoundary>
            ) : (
              /* The tool this tab was made from is gone from the registry — say so
                 rather than rendering an empty card that looks like a load bug. */
              <p className="px-2 py-6 text-center text-[11px] text-slate-400 dark:text-dark-text3">
                "{tab.label}" is no longer available.
              </p>
            )}
          </div>
        </div>
      </ResizableToolContainer>

      <AttachedWidgetSlot slotKey={slotKey} label={tab.label} canEdit={canEdit} {...slot} />
    </div>
  );
}
