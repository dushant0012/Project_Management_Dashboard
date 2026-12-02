import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check, ChevronDown, ChevronRight, Edit3, GripVertical, LayoutPanelLeft, Plus, Search, Settings2, Sparkles,
} from "lucide-react";
import {
  useGetDesignerPipelineItemsQuery, useGetDesignerPipelineStagesQuery,
} from "../../store/driveApi";
import { AddComponentModal } from "./AddComponentModal";
import { ConfigureModal } from "./ConfigureModal";
import { ResizableToolContainer } from "./ResizableToolContainer";
import { REGISTRY, REGISTRY_BY_ID } from "./registry";
import { WidgetBoundary } from "./WidgetBoundary";
import {
  ROLE_PRESETS, type PanelData, type PanelLayout, type RolePreset, type WidgetDef,
  type WidgetInstance, type WidgetSettings,
} from "./types";

/* Every control on the collapsed rail is the same 32px square with the same
   corner — a toolbar reads as one thing only if its targets do. */
const RAIL_BTN =
  "grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 motion-reduce:transition-none";

const MIN_W = 288;
const MAX_W = 520;

type Props = {
  connectionKey?: string;
  canEdit?: boolean;
  layout: PanelLayout;
  setLayout: (next: PanelLayout | ((prev: PanelLayout) => PanelLayout)) => void;
  saving: boolean;
  /** Widget id currently being dragged out of the library, if any. */
  draggedLibId?: string | null;
  onLibDropped?: () => void;
  onAddWidget: (def: WidgetDef, atIndex?: number, settings?: WidgetSettings, title?: string) => void;
  /* Opens the app's global search from this rail, so the one column of controls
     down the right edge covers searching too. */
  onToggleSearch?: () => void;
  /** The host's own board, when its board is not the designer pipeline.
   *
   *  Self-fetching only ever worked for the Task Tracker, whose board IS the
   *  pipeline. On a page whose board is something else the panel was reading a
   *  different dataset than the one on screen beside it — every count, chart
   *  and filter value belonged to another board. A host that owns different
   *  rows hands them in here and the queries below are skipped. */
  boardData?: PanelData;
};

/* The right-hand panel for the Task Tracker.

   Mounted beside TaskTrackerView rather than inside it, so it stays live for
   every tab on the board — the two that exist today and the ones being added
   this week — without any of those tabs knowing it is there.

   Layout state is owned by the page: the component library sits on the other
   side of the board and also needs to write to it. */
export default function PanelHost({
  connectionKey, layout, setLayout, saving, canEdit = true,
  draggedLibId, onLibDropped, onAddWidget, onToggleSearch, boardData,
}: Props) {
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const resolvedConnectionKey = connectionKey?.trim() || "";

  /* The page keeps an in-flow spacer for content sizing, while the actual
     panel is pinned to the viewport edge. Publish that live width so
     the shell's global-search header can stop before the rail instead of
     opening underneath it. */
  useEffect(() => {
    const panelWidth = layout.open ? layout.width : 48;
    document.documentElement.style.setProperty("--tdo-right-panel-w", `${panelWidth}px`);
    return () => {
      document.documentElement.style.removeProperty("--tdo-right-panel-w");
    };
  }, [layout.open, layout.width]);

  /* Rendered in both the collapsed rail and the open panel's header, so global
     search is reachable in either state. */
  const searchButton = onToggleSearch ? (
    <button
      onClick={onToggleSearch}
      title="Global search (Ctrl+K)"
      aria-label="Open global search"
      className={`${RAIL_BTN} border border-slate-200 bg-white text-slate-500 hover:border-indigo-500/60 hover:text-indigo-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-dark-accent/50 dark:hover:text-dark-accent`}
    >
      <Search className="h-4 w-4" />
    </button>
  ) : null;

  /* Cards open collapsed — the panel is a shelf of tools first, and a stack of
     full-height widgets second. Expanding is per placement, so two copies of
     the same widget can be open and shut independently. */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  /* Every card's own DOM node, by uid — so a rail icon can scroll straight
     to its card once the panel opens, the same way a table of contents
     jumps to a heading. */
  const cardElsRef = useRef<Map<string, HTMLElement>>(new Map());
  /* Which card the rail just asked to be brought into view — briefly ringed
     to draw the eye, then cleared once the highlight has had its moment. */
  const [focusUid, setFocusUid] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [configuring, setConfiguring] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<RolePreset | null>(null);
  useEffect(() => { if (!canEdit) { setAdding(false); setConfiguring(null); } }, [canEdit]);

  /* Same query args the board already uses, so RTK Query serves both from one
     cache entry — the panel costs no extra request. */
  const { data: stages } = useGetDesignerPipelineStagesQuery(
    { connectionKey: resolvedConnectionKey },
    { skip: !resolvedConnectionKey || !!boardData },
  );
  const { data: items } = useGetDesignerPipelineItemsQuery(
    { connectionKey: resolvedConnectionKey },
    { skip: !resolvedConnectionKey || !!boardData },
  );

  const data: PanelData = useMemo(
    () => boardData ?? { items: items ?? [], stages: stages ?? [], connectionKey: resolvedConnectionKey },
    [boardData, items, stages, resolvedConnectionKey],
  );

  /* ---- layout mutations ------------------------------------------------- */

  const panelItems = Array.isArray(layout?.items) ? layout.items : [];

  const setItems = useCallback(
    (fn: (prev: WidgetInstance[]) => WidgetInstance[]) => {
      if (canEditRef.current) setLayout((l) => ({ ...l, items: fn(Array.isArray(l?.items) ? l.items : []) }));
    },
    [setLayout],
  );

  const patchSettings = (widgetUid: string, patch: WidgetSettings) =>
    setItems((prev) =>
      prev.map((w) => (w.uid === widgetUid ? { ...w, settings: { ...w.settings, ...patch } } : w)),
    );

  /* What a rail icon click does: open the panel (a no-op if it already is),
     expand that tool's own card, and scroll straight to it. `usePanelLayout`
     guarantees every `REGISTRY` id already has a placement here — see its
     own registry-merge — so this only ever fails to find one for an id that
     was removed from the registry entirely, in which case there is nothing
     to scroll to and opening the panel is still the right fallback. */
  const focusWidget = useCallback(
    (registryId: string) => {
      const canonical = REGISTRY_BY_ID[registryId]?.id ?? registryId;
      const inst = panelItems.find((w) => (REGISTRY_BY_ID[w.id]?.id ?? w.id) === canonical);
      setLayout((l) => (l.open ? l : { ...l, open: true }));
      window.dispatchEvent(new CustomEvent("collapseSidebar"));
      if (!inst) return;
      setExpanded((prev) => (prev[inst.uid] ? prev : { ...prev, [inst.uid]: true }));
      setFocusUid(inst.uid);
    },
    [panelItems, setLayout],
  );

  /* Runs once the panel has actually opened and the card's own node exists —
     ref callbacks land during commit, before effects, so `cardElsRef` is
     already populated by the time this fires. The highlight ring clears
     itself after a moment; it's a "look here" cue, not a persistent state. */
  useEffect(() => {
    if (!focusUid || !layout.open) return;
    const el = cardElsRef.current.get(focusUid);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    const t = window.setTimeout(() => setFocusUid((cur) => (cur === focusUid ? null : cur)), 1600);
    return () => window.clearTimeout(t);
  }, [focusUid, layout.open]);

  /* What the boundary's "reset" offers: settings persisted by an older build are
     the usual reason a body throws, so drop back to the registry defaults. */
  const resetWidget = (widgetUid: string, def: WidgetDef) =>
    setItems((prev) =>
      prev.map((w) => (w.uid === widgetUid ? { ...w, settings: { ...def.defaults } } : w)),
    );

  /* A preset replaces the whole panel, so keep the outgoing arrangement around
     for one undo — otherwise a curious click silently destroys someone's work. */
  const undoStack = useRef<WidgetInstance[] | null>(null);
  const [undoable, setUndoable] = useState(false);

  const applyRolePreset = (preset: RolePreset) => {
    if (!canEditRef.current) return;
    undoStack.current = Array.isArray(layout?.items) ? [...layout.items] : [];
    setUndoable(true);
    setActivePreset(preset);
    setLayout((l) => ({ ...l, items: ROLE_PRESETS[preset].map((w) => ({ ...w, settings: { ...w.settings } })) }));
  };

  const undoPreset = () => {
    if (!canEditRef.current) return;
    const prevItems = undoStack.current;
    if (!prevItems) return;
    undoStack.current = null;
    setUndoable(false);
    setActivePreset(null);
    setLayout((l) => ({ ...l, items: prevItems }));
  };

  /* ---- one drop model for both reorder and library drags ---------------- */

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  useEffect(() => { if (!canEdit) { setDragIndex(null); setDropIndex(null); } }, [canEdit]);

  const isLibDrag = !!draggedLibId;
  const draggedDef = draggedLibId ? REGISTRY_BY_ID[draggedLibId] : null;

  /** Half-way test, so the marker lands on the side of the card you point at. */
  const indexFromPointer = (e: React.DragEvent, i: number) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? i : i + 1;
  };

  const resetDrag = () => {
    setDragIndex(null);
    setDropIndex(null);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!canEditRef.current) return;
    e.preventDefault();
    const target = dropIndex;

    /* `dragIndex` is set only by this panel's own cards, so it is what tells a
       reorder apart from a drop out of the library — and it has to be asked
       first. A card also puts its id on the dataTransfer under `widgetId`,
       because the popup tabs read that key to attach a tool; reading the id
       first meant every reorder looked like a library drop and added a second
       copy of the card being moved.

       This branch returns whatever happens. Landing somewhere that set no
       drop marker is a drag that goes nowhere, not a new widget — falling
       through on `target === null` would spawn the duplicate all over again. */
    if (dragIndex !== null) {
      if (target !== null) {
        /* Removing the dragged card first shifts everything after it up by one,
           so a forward move needs the target pulled back to match. */
        const to = target > dragIndex ? target - 1 : target;
        if (to !== dragIndex) {
          setItems((prev) => {
            const next = [...prev];
            const [moved] = next.splice(dragIndex, 1);
            next.splice(to, 0, moved);
            return next;
          });
        }
      }
      resetDrag();
      return;
    }

    /* `draggedLibId` is the library drawer's own signal and the more direct of
       the two; the dataTransfer key covers a drag that began before the prop
       reached us. */
    const libId = draggedLibId || e.dataTransfer.getData("widgetId");
    if (libId) {
      const def = REGISTRY_BY_ID[libId];
      if (def) onAddWidget(def, target ?? panelItems.length);
      onLibDropped?.();
    }
    resetDrag();
  };

  /* ---- width resize ----------------------------------------------------- */

  const resizing = useRef(false);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    resizing.current = true;
    const startX = e.clientX;
    const startW = layout.width;

    const onMove = (ev: MouseEvent) => {
      if (!resizing.current) return;
      setLayout((l) => ({ ...l, width: Math.min(MAX_W, Math.max(MIN_W, startW + (startX - ev.clientX))) }));
    };
    const onUp = () => {
      resizing.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  /* ---- collapsed rail --------------------------------------------------- */

  if (!layout.open) {
    const open = () => {
      setLayout((l) => ({ ...l, open: true }));
      window.dispatchEvent(new CustomEvent("collapseSidebar"));
    };

    /* One vertical toolbar, three bands: what you search with, what you work
       with, and what you do to the panel. Uniform 32px targets and one gap
       size throughout — the icons used to sit at three different rhythms,
       which is what made the rail read as a pile rather than a toolbar. */
    return (
      <>
      <div aria-hidden className="w-12 shrink-0" />
      <aside data-panel-host className="fixed inset-y-0 right-0 z-[100] flex w-12 flex-col items-center border-l border-slate-200 bg-white pb-2.5 pt-0 dark:border-dark-border dark:bg-dark-bg2">
        {searchButton}

        <div className="my-1 h-px w-6 bg-slate-200 dark:bg-dark-border" />

        <button
          onClick={open}
          title="Open panel"
          aria-label="Open panel"
          className={RAIL_BTN + " bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-sm hover:opacity-90"}
        >
          <LayoutPanelLeft className="h-4 w-4" />
        </button>

        {REGISTRY.length > 0 && <div className="my-2 h-px w-6 bg-slate-200 dark:bg-dark-border" />}

        {/* Every tool the registry has, always — not just whatever the saved
            layout happens to list. Static, permanent, and needs no drag from
            a library to be here. Scrolls rather than pushing the footer off
            the rail when there are more tools than the screen is tall;
            `no-scrollbar`-style hidden scrollbar keeps the rail's own clean
            32px-square rhythm instead of a visible track breaking it up. */}
        <div className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {REGISTRY.map((def) => {
            const Icon = def.Icon;
            return (
              <button
                key={def.id}
                onClick={() => focusWidget(def.id)}
                title={def.label}
                aria-label={`Open panel — jump to ${def.label}`}
                className={`${RAIL_BTN} border border-slate-200 hover:border-indigo-500/50 dark:border-dark-border2/60 dark:hover:border-dark-accent/50 ${def.tint}`}
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          })}
        </div>

        <div className="my-2 h-px w-6 bg-slate-200 dark:bg-dark-border" />

        <div className="flex flex-col items-center gap-1.5">
          <button
            disabled={!canEdit} onClick={() => { if (canEdit) { open(); setAdding(true); } }}
            title="Add a component"
            aria-label="Add a component"
            className={`${RAIL_BTN} border border-dashed border-slate-300 text-slate-400 hover:border-indigo-500 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent`}
          >
            <Plus className="h-4 w-4" />
          </button>

        </div>
      </aside>
      </>
    );
  }

  /* ---- expanded panel --------------------------------------------------- */

  /* A plain function, not a component defined in render: as a component React
     would see a brand-new type on every keystroke of the drag and remount the
     marker each time, killing its transition. */
  const marker = (index: number) =>
    dropIndex === index ? (
      isLibDrag ? (
        <div
          className="my-2 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-indigo-500 bg-indigo-50/70 px-4 py-5 text-center shadow-[0_0_24px_-6px_rgba(99,102,241,.75)] dark:border-dark-accent dark:bg-dark-accent/[0.12]"
          aria-live="polite"
        >
          <Sparkles className="mb-1 h-4 w-4 text-indigo-600 dark:text-dark-accent" />
          <p className="text-[11.5px] font-bold text-indigo-900 dark:text-dark-text">
            Drop &ldquo;{draggedDef?.label ?? "component"}&rdquo; here
          </p>
          <p className="mt-0.5 text-[9.5px] font-semibold text-indigo-600 dark:text-dark-accent">
            position {index + 1} of {panelItems.length + 1}
          </p>
        </div>
      ) : (
        <div className="my-2 flex items-center gap-1.5" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-indigo-500 dark:bg-dark-accent" />
          <span className="h-0.5 flex-1 rounded-full bg-indigo-500 shadow-[0_0_10px_rgb(99_102_241)] dark:bg-dark-accent" />
        </div>
      )
    ) : null;

  return (
    <>
      <div aria-hidden className="shrink-0" style={{ width: layout.width }} />
      <aside
        data-panel-host
        style={{ width: layout.width }}
        onDragOver={(e) => {
          if (!canEdit) return;
          /* Claim the drag even over padding, otherwise the browser refuses the
             drop and the card snaps back with no explanation. */
          e.preventDefault();
          if (dropIndex === null) setDropIndex(panelItems.length);
        }}
        onDragLeave={(e) => {
          /* dragleave also fires when crossing into a child, so only clear when
             the pointer has genuinely left the panel. */
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropIndex(null);
        }}
        onDrop={handleDrop}
        className={`fixed inset-y-0 right-0 z-[100] flex flex-col border-l bg-slate-50/50 transition-colors dark:bg-dark-bg2 ${
          isLibDrag
            ? "border-indigo-400 dark:border-dark-accent"
            : "border-slate-200 dark:border-dark-border"
        }`}
      >
        <div
          onMouseDown={startResize}
          title="Drag to resize"
          className="group absolute left-0 top-0 z-20 h-full w-1.5 -translate-x-1/2 cursor-col-resize"
        >
          <div className="mx-auto h-full w-px bg-transparent transition-colors group-hover:bg-indigo-500 dark:group-hover:bg-dark-accent" />
        </div>

        <header className="flex flex-col space-y-2 border-b border-slate-200 bg-white px-3 py-2.5 dark:border-dark-border dark:bg-dark-bg2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-sm">
                <LayoutPanelLeft className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h2 className="truncate text-[13px] font-semibold tracking-tight text-slate-900 dark:text-dark-text">My Panel</h2>
                  <span className="rounded-md border border-indigo-200/60 bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-indigo-600 dark:border-dark-accent/30 dark:bg-dark-accent/15 dark:text-dark-accent">
                    Studio
                  </span>
                </div>
                <p className="text-[9px] text-slate-500 dark:text-dark-text3">
                  {saving ? (
                    <span className="font-semibold text-emerald-500 dark:text-emerald-400">Saving…</span>
                  ) : (
                    `${panelItems.length} component${panelItems.length === 1 ? "" : "s"} · auto-saved`
                  )}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {searchButton}
              <button
                onClick={() => setLayout((l) => ({ ...l, open: false }))}
                title="Collapse panel"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white text-slate-500 transition-colors hover:border-indigo-500/60 hover:text-indigo-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-dark-accent/50 dark:hover:text-dark-accent"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 border-t border-slate-100 pt-1 dark:border-dark-border/60">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">Preset</span>
            {(["Designer", "Manager"] as RolePreset[]).map((r) => (
              <button
                key={r}
                disabled={!canEdit} onClick={() => applyRolePreset(r)}
                className={`rounded-md px-2 py-0.5 text-[9.5px] font-bold transition-all ${
                  activePreset === r
                    ? "bg-indigo-600 text-white shadow-sm dark:bg-indigo-500"
                    : "bg-slate-100 text-slate-600 hover:text-slate-900 dark:bg-dark-bg3/80 dark:text-dark-text3 dark:hover:text-dark-text"
                }`}
              >
                {r}
              </button>
            ))}
            {undoable && (
              <button
                disabled={!canEdit} onClick={undoPreset}
                className="ml-auto rounded-md px-1.5 py-0.5 text-[9.5px] font-bold text-slate-500 underline decoration-dotted underline-offset-2 hover:text-indigo-600 dark:text-dark-text3 dark:hover:text-dark-accent"
              >
                Undo
              </button>
            )}
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
          {panelItems.length === 0 && dropIndex === null && (
            <div className="mt-6 flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white/50 px-4 py-8 text-center dark:border-dark-border2 dark:bg-dark-bg3/30">
              <Sparkles className="h-5 w-5 text-indigo-500 dark:text-dark-accent" />
              <p className="text-[11.5px] font-semibold text-slate-800 dark:text-dark-text">Your panel is empty</p>
              <p className="text-[10.5px] leading-relaxed text-slate-500 dark:text-dark-text3">
                Drag a component in from the library, or add one here.
              </p>
              <button
                disabled={!canEdit} onClick={() => { if (canEdit) setAdding(true); }}
                className="mt-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[10.5px] font-bold text-white shadow-sm dark:bg-dark-accent"
              >
                Add your first component
              </button>
            </div>
          )}

          {panelItems.map((w, i) => {
            const def = REGISTRY_BY_ID[w.id];
            if (!def) return null;
            const isDragging = dragIndex === i;

            return (
              <div key={w.uid}>
                {marker(i)}

                <ResizableToolContainer
                  settings={{ ...def.defaults, ...w.settings }}
                  onSettingsChange={(patch) => patchSettings(w.uid, patch)}
                  surface="panel"
                  enabled={canEdit && !!expanded[w.uid]}
                  className="w-full"
                  ariaLabel={`${w.title || def.label} panel tool`}
                >
                  <section
                    ref={(el) => {
                      if (el) cardElsRef.current.set(w.uid, el);
                      else cardElsRef.current.delete(w.uid);
                    }}
                    onDragOver={(e) => { if (!canEdit) return; e.preventDefault(); setDropIndex(indexFromPointer(e, i)); }}
                    onDrop={handleDrop}
                    className={`group relative overflow-hidden rounded-xl border bg-white p-2.5 shadow-2xs transition-all duration-200 dark:bg-dark-bg2/90 ${
                      expanded[w.uid] ? "flex h-full min-h-0 flex-col" : ""
                    } ${
                      isDragging
                        ? "scale-[.98] border-indigo-500 opacity-40 dark:border-dark-accent"
                        : focusUid === w.uid
                        ? "border-indigo-500 ring-2 ring-indigo-500/40 dark:border-dark-accent dark:ring-dark-accent/40"
                        : "border-slate-200/90 hover:border-indigo-500/50 dark:border-dark-border2/80 dark:hover:border-dark-accent/50"
                    }`}
                  >
                  {/* The header is the drag handle, not the whole card. Dragging
                      the card itself would stop the inputs in the body from
                      being selectable; dragging only on the grip broke the thing
                      this panel exists for — pulling a tool across onto a popup
                      tab. The header carries no inputs, so it can do both. */}
                  <div
                    draggable={canEdit}
                    onDragStart={(e) => {
                      if (!canEditRef.current) { e.preventDefault(); return; }
                      setDragIndex(i);
                      e.dataTransfer.effectAllowed = "copyMove";
                      e.dataTransfer.setData("widgetId", w.id);
                      e.dataTransfer.setData("text/plain", w.id);
                    }}
                    onDragEnd={resetDrag}
                    className="flex shrink-0 cursor-grab items-center gap-2 active:cursor-grabbing"
                  >
                    <span
                      title="Drag to reorder, or onto a popup tab to attach it"
                      className="text-slate-400 dark:text-dark-text3"
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                    </span>

                    <div className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-slate-200/80 dark:border-dark-border2 ${def.tint}`}>
                      <def.Icon className="h-3.5 w-3.5" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <h4 className="truncate text-xs font-bold text-slate-900 dark:text-dark-text">
                          {w.title || def.label}
                        </h4>
                        <span className="rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[8.5px] font-bold uppercase text-slate-600 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3">
                          {def.category}
                        </span>
                      </div>
                      <p className="truncate text-[10px] text-slate-500 dark:text-dark-text3">
                        {w.id === "analytics" || w.id === "chart"
                          ? `Analytics (${w.settings.chartType || "Bar/Line"})`
                          : w.id === "sheet"
                          ? `Sheet View (${w.settings.mode || "Auto-Sync"})`
                          : w.id === "approvals"
                          ? "Approval Queue Deck"
                          : w.id === "dropdown"
                          ? `Dropdown (${w.settings.source || "Board Owner"})`
                          : def.label}
                      </p>
                    </div>

                    {/* No remove/delete action here on purpose — the panel is
                        a permanent, pre-populated tool shelf now (every
                        `REGISTRY` tool, always), not a user-curated list, so
                        there is nothing here to accidentally delete. */}
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setExpanded((prev) => ({ ...prev, [w.uid]: !prev[w.uid] }))}
                        title={expanded[w.uid] ? "Collapse" : "Expand"}
                        aria-expanded={!!expanded[w.uid]}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-500 transition-colors hover:border-indigo-500 hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent"
                      >
                        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded[w.uid] ? "rotate-180" : ""}`} />
                      </button>
                      <button
                        disabled={!canEdit} onClick={() => { if (canEdit) setConfiguring(w.uid); }}
                        title="Configure settings"
                        className="rounded-lg border border-slate-200 bg-slate-50 p-1.5 text-slate-500 transition-colors hover:border-indigo-500 hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent"
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                    {expanded[w.uid] && (
                      <div className="mt-2.5 min-h-0 flex-1 overflow-auto border-t border-slate-100 pt-2.5 pr-1 dark:border-dark-border/60">
                        <WidgetBoundary label={def.label} onReset={() => resetWidget(w.uid, def)}>
                          <fieldset key={canEdit ? "editable" : "read-only"} disabled={!canEdit}>
                          <def.Body
                            settings={{ ...def.defaults, ...w.settings }}
                            data={data}
                            onSettingsChange={(patch) => patchSettings(w.uid, patch)}
                          />
                          </fieldset>
                        </WidgetBoundary>
                      </div>
                    )}
                  </section>
                </ResizableToolContainer>
              </div>
            );
          })}

          {marker(panelItems.length)}

          {panelItems.length > 0 && (
            <button
              disabled={!canEdit} onClick={() => { if (canEdit) setAdding(true); }}
              className="w-full rounded-xl border border-dashed border-slate-300 py-2.5 text-[10.5px] font-bold text-slate-500 transition-colors hover:border-indigo-500 hover:text-indigo-600 dark:border-dark-border2 dark:text-dark-text3 dark:hover:border-dark-accent dark:hover:text-dark-accent"
            >
              + Add a component
            </button>
          )}
        </div>
      </aside>

      {canEdit && adding && (
        <AddComponentModal
          data={data}
          onAdd={(def, settings, title) => {
            if (!canEditRef.current) return;
            onAddWidget(def, undefined, settings, title);
            setAdding(false);
          }}
          onClose={() => setAdding(false)}
        />
      )}

      {canEdit && configuring && (() => {
        const inst = panelItems.find((w) => w.uid === configuring);
        if (!inst) return null;
        return (
          <ConfigureModal
            instance={inst}
            data={data}
            onClose={() => setConfiguring(null)}
            onSave={({ title, settings }) => {
              setItems((prev) => prev.map((w) => (w.uid === inst.uid ? { ...w, title, settings } : w)));
              setConfiguring(null);
            }}
          />
        );
      })()}
    </>
  );
}
