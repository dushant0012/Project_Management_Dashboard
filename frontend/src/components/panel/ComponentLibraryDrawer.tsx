import { useMemo, useState } from "react";
import { GripVertical, Plus, Search, Sparkles, X } from "lucide-react";
import { CATEGORIES, REGISTRY } from "./registry";
import type { WidgetDef } from "./types";

/* The browser's default drag image is a washed-out screenshot of the row.
   Building a small card and handing it to setDragImage gives the tilted,
   lifted chip the design calls for — the snapshot is taken at drag start, so
   the rotation and shadow are baked in. */
function makeDragGhost(def: WidgetDef): HTMLElement {
  const el = document.createElement("div");
  /* textContent, not innerHTML — a label is user-facing copy and must never be
     able to inject markup into the page. */
  const dot = document.createElement("span");
  dot.style.cssText = "width:6px;height:6px;border-radius:50%;background:#fff;opacity:.85;flex:none";
  const text = document.createElement("span");
  text.textContent = def.label;
  text.style.cssText = "font-weight:800;font-size:12px;letter-spacing:-.01em";
  el.append(dot, text);
  el.style.cssText = [
    "position:fixed", "top:-9999px", "left:-9999px",
    "display:flex", "align-items:center", "gap:8px",
    "padding:9px 13px", "border-radius:12px",
    "background:rgba(99,102,241,.97)", "color:#fff",
    "border:1.5px solid rgba(255,255,255,.35)",
    "box-shadow:0 18px 38px -10px rgba(79,70,229,.85)",
    "font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif",
    "transform:rotate(-4deg)", "white-space:nowrap", "pointer-events:none",
  ].join(";");
  document.body.appendChild(el);
  return el;
}

export default function ComponentLibraryDrawer({
  isOpen,
  onClose,
  onAddWidget,
  onDragStartWidget,
  onDragEndWidget,
}: {
  isOpen: boolean;
  onClose: () => void;
  onAddWidget: (def: WidgetDef) => void;
  onDragStartWidget?: (widgetId: string) => void;
  onDragEndWidget?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedCat, setSelectedCat] = useState<string>("All");
  const [justAdded, setJustAdded] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return REGISTRY.filter(
      (w) =>
        (selectedCat === "All" || w.category === selectedCat) &&
        (!q || w.label.toLowerCase().includes(q) || w.blurb.toLowerCase().includes(q)),
    );
  }, [query, selectedCat]);

  if (!isOpen) return null;

  const add = (def: WidgetDef) => {
    onAddWidget(def);
    /* A component lands 300px away on the other side of the board; without a
       confirmation right here the click reads as "nothing happened". */
    setJustAdded(def.id);
    setTimeout(() => setJustAdded((cur) => (cur === def.id ? null : cur)), 1100);
  };

  return (
    <aside className="z-20 flex h-full w-[280px] shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-white shadow-xl animate-slide-in dark:border-dark-border dark:bg-dark-bg2">
      <header className="flex items-center justify-between border-b border-slate-200 px-3.5 py-3 dark:border-dark-border">
        <div className="flex items-center gap-2">
          <div className="grid h-6 w-6 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-500 text-white">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div>
            <h3 className="text-[12.5px] font-bold tracking-tight text-slate-900 dark:text-dark-text">Component Library</h3>
            <p className="text-[9.5px] text-slate-500 dark:text-dark-text3">Drag one across, or press +</p>
          </div>
        </div>
        <button
          onClick={onClose}
          title="Close library"
          className="grid h-6 w-6 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-dark-text3 dark:hover:bg-dark-bg3 dark:hover:text-dark-text"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="border-b border-slate-100 p-3 dark:border-dark-border/60">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-dark-text3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search components…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-[11px] text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-indigo-500 dark:border-dark-border2 dark:bg-dark-bg3/60 dark:text-dark-text dark:placeholder:text-dark-text3 dark:focus:border-dark-accent"
          />
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1">
          {["All", ...CATEGORIES].map((cat) => (
            <button
              key={cat}
              onClick={() => setSelectedCat(cat)}
              className={`rounded-md px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide transition-all ${
                selectedCat === cat
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "bg-slate-100 text-slate-600 hover:text-slate-900 dark:bg-dark-bg3 dark:text-dark-text3 dark:hover:text-dark-text"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
        {filtered.length === 0 && (
          <div className="grid place-items-center py-12 text-center">
            <Sparkles className="mb-2 h-4 w-4 text-slate-400 dark:text-dark-text3" />
            <p className="text-[11px] text-slate-600 dark:text-dark-text2">Nothing matches “{query}”.</p>
          </div>
        )}

        {CATEGORIES.map((cat) => {
          const items = filtered.filter((w) => w.category === cat);
          if (!items.length) return null;

          return (
            <div key={cat} className="space-y-1">
              <div className="flex items-center gap-1.5 px-1 py-1">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-400 dark:text-dark-text3">{cat}</span>
                <span className="h-px flex-1 bg-slate-200 dark:bg-dark-border/60" />
                <span className="text-[9px] font-semibold tabular-nums text-slate-400 dark:text-dark-text3">{items.length}</span>
              </div>

              <div className="space-y-1.5">
                {items.map((w) => {
                  const added = justAdded === w.id;
                  return (
                    <div
                      key={w.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("widgetId", w.id);
                        e.dataTransfer.effectAllowed = "copy";
                        const ghost = makeDragGhost(w);
                        e.dataTransfer.setDragImage(ghost, 18, 18);
                        /* Safari and Firefox read the node during this tick, so
                           it can only be removed once the drag has started. */
                        setTimeout(() => ghost.remove(), 0);
                        onDragStartWidget?.(w.id);
                      }}
                      onDragEnd={() => onDragEndWidget?.()}
                      className={`group relative flex cursor-grab items-center gap-2 rounded-xl border p-2.5 transition-all duration-150 active:cursor-grabbing ${
                        added
                          ? "border-emerald-500 bg-emerald-50 dark:border-emerald-500/60 dark:bg-emerald-500/10"
                          : "border-slate-200 bg-slate-50/70 hover:-translate-y-px hover:border-indigo-500/60 hover:bg-indigo-50/50 hover:shadow-md dark:border-dark-border2/80 dark:bg-dark-bg3/50 dark:hover:border-dark-accent/60 dark:hover:bg-dark-accent/[0.08]"
                      }`}
                    >
                      <span className="shrink-0 text-slate-400 group-hover:text-indigo-600 dark:text-dark-text3 dark:group-hover:text-dark-accent">
                        <GripVertical className="h-3.5 w-3.5" />
                      </span>
                      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${w.tint}`}>
                        <w.Icon className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11px] font-bold text-slate-800 dark:text-dark-text">{w.label}</p>
                        <p className="truncate text-[9.5px] leading-tight text-slate-500 dark:text-dark-text3">
                          {added ? "Added to your panel" : w.blurb}
                        </p>
                      </div>
                      <button
                        onClick={() => add(w)}
                        title="Add to panel"
                        className={`grid h-6 w-6 shrink-0 place-items-center rounded-lg border transition-all ${
                          added
                            ? "border-emerald-500 bg-emerald-500 text-white opacity-100"
                            : "border-slate-200 bg-white text-slate-500 opacity-0 hover:border-indigo-500 hover:text-indigo-600 group-hover:opacity-100 dark:border-dark-border dark:bg-dark-bg2 dark:text-dark-text3 dark:hover:text-dark-accent"
                        }`}
                      >
                        <Plus className={`h-3 w-3 transition-transform ${added ? "rotate-45" : ""}`} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
