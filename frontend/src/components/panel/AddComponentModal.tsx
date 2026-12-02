import { useMemo, useState } from "react";
import { Search, Plus, Settings2, Sparkles } from "lucide-react";
import { Modal } from "./Modal";
import { ConfigureModal } from "./ConfigureModal";
import { CATEGORIES, REGISTRY } from "./registry";
import { uid, type PanelData, type WidgetDef, type WidgetSettings } from "./types";

/* The gallery. Left rail filters by category, centre is the grid, right shows
   the widget rendering with this board's real numbers — so the choice is made
   on what it will actually look like, not on a name. */
export function AddComponentModal({
  data,
  onAdd,
  onClose,
  responsive = false,
}: {
  responsive?: boolean;
  data: PanelData;
  /* `settings` and `title` arrive when the card was set up before adding, so a
     widget can land on the panel already configured instead of needing a second
     trip through its settings. */
  onAdd: (def: WidgetDef, settings?: WidgetSettings, title?: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [hovered, setHovered] = useState<WidgetDef>(REGISTRY[0]);
  /* The card whose gear was clicked. Its settings screen is the same component
     the panel uses, driven by a draft instance that only becomes real on save. */
  const [configuring, setConfiguring] = useState<WidgetDef | null>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return REGISTRY.filter(
      (w) =>
        (category === "All" || w.category === category) &&
        (!q || w.label.toLowerCase().includes(q) || w.blurb.toLowerCase().includes(q)),
    );
  }, [query, category]);

  const Preview = hovered.Body;

  return (
    <Modal
      title={responsive ? "Add a tool tab" : "Add something to your panel"}
      subtitle="Pick a card. You can change how it looks straight after, and move it any time."
      onClose={onClose}
      width={900}
    >
      {/* "studio-tool-gallery" has no stylesheet, so the responsive (Add tab)
          variant fell back to block layout; use the same flex shell as the panel. */}
      <div className="flex min-h-[420px]">
        {/* categories */}
        <aside className="w-[150px] shrink-0 border-r border-dark-border bg-dark-bg3/40 p-3">
          {["All", ...CATEGORIES].map((c) => {
            const n = c === "All" ? REGISTRY.length : REGISTRY.filter((w) => w.category === c).length;
            const active = category === c;
            return (
              <button
                key={c}
                onClick={() => setCategory(c)}
                className={`mb-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                  active
                    ? "bg-dark-accent/15 text-dark-accent"
                    : "text-dark-text3 hover:bg-dark-bg3 hover:text-dark-text2"
                }`}
              >
                {c}
                <span className="ml-auto text-[9.5px] tabular-nums opacity-70">{n}</span>
              </button>
            );
          })}
        </aside>

        {/* grid */}
        <div className="min-w-0 flex-1 p-4">
          <div className="relative mb-3.5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dark-text3" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search — try chart, date, links…"
              className="w-full rounded-lg border border-dark-border2 bg-dark-bg3/60 py-2 pl-9 pr-3 text-[12px] text-dark-text outline-none transition-colors placeholder:text-dark-text3 focus:border-dark-accent"
            />
          </div>

          {results.length === 0 ? (
            <div className="grid place-items-center py-16 text-center">
              <Sparkles className="mb-2 h-5 w-5 text-dark-text3" />
              <p className="text-[12px] text-dark-text2">Nothing matches “{query}”.</p>
              <p className="mt-1 text-[11px] text-dark-text3">Try a shorter word.</p>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2.5">
              {results.map((w) => (
                /* A div, not a button: the footer row holds two of its own
                   buttons, and a button inside a button is invalid markup that
                   browsers resolve by dropping one of them. */
                <div
                  key={w.id}
                  onMouseEnter={() => setHovered(w)}
                  className="group flex flex-col rounded-xl border border-dark-border2 bg-dark-bg3/50 p-3 transition-all duration-150 focus-within:border-dark-accent hover:-translate-y-0.5 hover:border-dark-accent/60 hover:bg-dark-accent/[0.07] hover:shadow-lg"
                >
                  <button
                    onFocus={() => setHovered(w)}
                    onClick={() => onAdd(w)}
                    className="flex flex-1 flex-col text-left focus:outline-none"
                  >
                    <span className={`grid h-8 w-8 place-items-center rounded-lg ${w.tint}`}>
                      <w.Icon className="h-4 w-4" />
                    </span>
                    <span className="mt-2 text-[11.5px] font-bold text-dark-text">{w.label}</span>
                    <span className="mt-1 text-[10px] leading-snug text-dark-text3">{w.blurb}</span>
                  </button>

                  {/* Add on the left, its settings on the right — the two things
                      you can do with a card, on the one row, in every card. */}
                  <div className="mt-2.5 flex items-center justify-between gap-2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                    <button
                      onClick={() => onAdd(w)}
                      className="inline-flex items-center gap-1 text-[10px] font-bold text-dark-accent"
                    >
                      <Plus className="h-3 w-3" /> {responsive ? "Add tab" : "Add to panel"}
                    </button>
                    <button
                      onClick={() => { setHovered(w); setConfiguring(w); }}
                      title={`Set up ${w.label} before adding it`}
                      aria-label={`Set up ${w.label}`}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-dark-border2 text-dark-text3 transition-colors hover:border-dark-accent hover:text-dark-accent"
                    >
                      <Settings2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* live preview */}
        <aside className="w-[248px] shrink-0 border-l border-dark-border bg-dark-bg3/40 p-4">
          <p className="mb-2.5 text-[8.5px] font-semibold uppercase tracking-[0.11em] text-dark-text3">
            Preview · your real data
          </p>
          <div className="overflow-hidden rounded-xl border border-dark-border2 bg-dark-bg2">
            <div className="flex items-center gap-2 border-b border-dark-border px-2.5 py-2">
              <span className={`grid h-5 w-5 place-items-center rounded-md ${hovered.tint}`}>
                <hovered.Icon className="h-3 w-3" />
              </span>
              <span className={`text-[9px] font-semibold uppercase tracking-[0.1em] ${hovered.accent}`}>
                {hovered.label}
              </span>
            </div>
            <div className="p-2.5">
              <Preview settings={hovered.defaults} data={data} onSettingsChange={() => {}} />
            </div>
          </div>
          <p className="mt-3 text-[10.5px] leading-relaxed text-dark-text3">{hovered.blurb}</p>
        </aside>
      </div>

      {configuring && (
        <ConfigureModal
          instance={{ uid: uid(), id: configuring.id, settings: { ...configuring.defaults } }}
          data={data}
          onClose={() => setConfiguring(null)}
          onSave={({ title, settings }) => { onAdd(configuring, settings, title); setConfiguring(null); }}
        />
      )}
    </Modal>
  );
}
